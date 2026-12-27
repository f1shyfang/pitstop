import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import type { Sql } from "postgres";
import { expect, it, vi } from "vitest";
import {
  isolated,
  nativeEnabled,
  response,
  signIn,
  tenant,
} from "@/test/social-posts/retrieval-runtime.postgres.test";
import type { SocialSettlementLocator } from "../application/ports";
import { canonical } from "../domain/context";
import type { SocialLateChallenge } from "../domain/operations";

type Transport = ReturnType<typeof vi.fn<typeof fetch>>;
async function queuePreparation(db: Sql) {
  // Load the worker after the native fixture has installed the Clerk and
  // network substitutes. All other services run against a fresh database.
  const { serviceCapabilityForCli } = await import("@/lib/jobs/service");
  const { workspaceId, actorId, brandId, account, command } = await tenant(db);
  const operationId = randomUUID();
  const id = { workspaceId, actorId, operationId };
  const brief = await command("create", "", {
    operationId: randomUUID(),
    fields: {
      platform: "x",
      subject: { brandId, productId: null, speakerId: null },
      audience: "makers",
      topic: "tools",
      objective: "teach",
      takeaway: "start small",
    },
  });
  const quote = await command("preparationQuote", brief.id, {
    operationId,
    briefRevision: brief.revision,
    mode: "brand_only",
    exclusions: [],
    briefProcessing: "allowed",
  });
  const queued = await command("prepare", brief.id, {
    operationId,
    quoteId: quote.quoteId,
    consent: true,
  });
  return {
    id,
    command,
    account,
    service: serviceCapabilityForCli("creative.jobs.run"),
    version: queued.version,
  };
}
async function lostPreparation(db: Sql, transport: Transport) {
  const { runSocialBatch } = await import("./social-worker");
  const { id, account, service } = await queuePreparation(db);
  const { workspaceId, actorId, operationId } = id;
  transport.mockRejectedValueOnce(new TypeError("Response lost"));
  expect((await runSocialBatch(service)).claimed).toBe(1);
  expect(transport).toHaveBeenCalledTimes(1);
  const [receipt] =
    await db`select reservation_id,evidence_id,operation_version,outcome from creative_social_delivery_receipts
    where workspace_id=${workspaceId} and actor_id=${actorId} and operation_id=${operationId}`;
  expect(receipt.outcome).toBe("unknown");
  const locator: SocialSettlementLocator = {
    ...id,
    reservationId: receipt.reservation_id,
    evidenceId: receipt.evidence_id,
  };
  const version: number = receipt.operation_version;
  const ledger = () =>
    db`select event_kind from billing_ledger where operation_id=${locator.reservationId} order by event_kind`;
  const hold = () =>
    db`select state,evidence_version,reconciliation_reason from billing_operations where id=${locator.reservationId}`;
  const credits = () =>
    db`select reserved::int,captured::int,available::int from billing_credit_lots where account_id=${account}`;
  const attempts = () =>
    db`select attempt_id,outcome from creative_social_attempt_receipts where workspace_id=${workspaceId} and actor_id=${actorId} and operation_id=${operationId} order by operation_version`;
  async function expectPending() {
    expect(await hold()).toEqual([
      {
        state: "reserved",
        evidence_version: 0,
        reconciliation_reason: "social_evidence_pending",
      },
    ]);
    expect(await ledger()).toEqual([{ event_kind: "reserve" }]);
    expect(await credits()).toEqual([
      { reserved: 1, captured: 0, available: 99 },
    ]);
  }
  await expectPending();
  expect(await attempts()).toMatchObject([
    { outcome: "submission_intent" },
    { outcome: "provider_unknown" },
  ]);

  // Revoke fresh dispatch and remove the active model. Only the approved
  // historic policy can verify the existing effect from this point on.
  signIn(null);
  await db`update creative_social_permissions set can_read=false,can_generate=false,can_write=false,version=version+1 where workspace_id=${workspaceId} and actor_id=${actorId}`;
  await db`update creative_social_rollouts set brand_only=false,rag=false where workspace_id=${workspaceId}`;
  const history = JSON.stringify([
    {
      platform: "x",
      settlementPolicyVersion: "v1",
      stagePlanVersion: "social-text-v1",
      manifest: {
        version: "v1",
        generationId: "vendor/write",
        generationServedId: "write-release",
        checkerId: "vendor/check",
        checkerServedId: "check-release",
      },
    },
  ]);
  vi.stubEnv("AI_GATEWAY_API_KEY", "");
  vi.stubEnv("SOCIAL_GENERATION_MODEL_MANIFEST", "");
  vi.stubEnv("SOCIAL_GENERATION_MODEL_EVIDENCE", "");
  vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "v2");
  vi.stubEnv("SOCIAL_SETTLEMENT_HISTORY", history);
  return {
    id,
    service,
    locator,
    version,
    history,
    ledger,
    credits,
    hold,
    attempts,
    expectPending,
  };
}

function reviewer() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const keyId = "reviewer";
  const config = {
    keyId,
    settlementPolicyVersion: "v1",
    modelVersion: "v1",
    platform: "x",
    publicKey: publicKey.export({ format: "pem", type: "spki" }),
  };
  function issue(binding: SocialLateChallenge, outcome: unknown) {
    const payload = { purpose: "social-late-v1", keyId, binding, outcome };
    const signature = sign(
      null,
      Buffer.from(canonical(payload)),
      privateKey,
    ).toString("base64");
    return { ...payload, signature };
  }
  return { config, issue };
}
function observed(status: "response" | "invalid_response") {
  return {
    status,
    observation: {
      modelId: "vendor/check",
      servedModelId: "check-release",
      responseId: randomUUID(),
      inputTokens: 20,
      outputTokens: 10,
    },
  };
}
const absent = { status: "known_not_submitted" };

it.runIf(nativeEnabled)(
  "expires a lost submission with its hold intact and reconciles later against the new receipt",
  async () => {
    await isolated(false, async (db, transport) => {
      const job = await lostPreparation(db, transport);
      const { getDb } = await import("@/lib/db");
      const { runSocialBatch } = await import("./social-worker");
      const { ingestSocialLateEvidence, readSocialLateChallenge } =
        await import("./social-reconciliation");
      const { id, service } = job;
      await db`update creative_social_text_operations set state=jsonb_set(state,'{deadline}','1'::jsonb)
        where workspace_id=${id.workspaceId} and actor_id=${id.actorId} and operation_id=${id.operationId}`;
      await runSocialBatch(service);
      expect(
        await db`select state->>'phase' as phase from creative_social_text_operations where operation_id=${id.operationId}`,
      ).toEqual([{ phase: "expired" }]);
      const [expired] =
        await db`select evidence_id,operation_version,outcome from creative_social_delivery_receipts
        where workspace_id=${id.workspaceId} and actor_id=${id.actorId} and operation_id=${id.operationId} order by operation_version desc limit 1`;
      expect(expired).toMatchObject({
        outcome: "unknown",
        operation_version: job.version + 1,
      });
      expect(expired.evidence_id).not.toBe(job.locator.evidenceId);
      await job.expectPending();
      expect(transport).toHaveBeenCalledTimes(1);

      const authority = reviewer();
      vi.stubEnv(
        "SOCIAL_LATE_EVIDENCE_KEYS",
        JSON.stringify([authority.config]),
      );
      const locator = { ...job.locator, evidenceId: expired.evidence_id };
      const challenge = await getDb().transaction((tx) =>
        readSocialLateChallenge(tx, service, locator),
      );
      await getDb().transaction((tx) =>
        ingestSocialLateEvidence(
          tx,
          service,
          locator,
          authority.issue(challenge, absent),
        ),
      );
      await runSocialBatch(service);
      await runSocialBatch(service);
      expect(await job.ledger()).toEqual([
        { event_kind: "released" },
        { event_kind: "reserve" },
      ]);
      expect(transport).toHaveBeenCalledTimes(1);
    });
  },
  60000,
);

async function scenario(db: Sql, transport: Transport) {
  const job = await lostPreparation(db, transport);
  const { getDb, closeDb } = await import("@/lib/db");
  const { serviceCapabilityForCli } = await import("@/lib/jobs/service");
  const {
    readSocialLateChallenge,
    ingestSocialLateEvidence,
    createSocialReconciler,
    listSocialSettlementReviews,
  } = await import("./social-reconciliation");
  const { service, locator, version, id } = job;
  const authority = reviewer();
  const approved = JSON.stringify([authority.config]);
  vi.stubEnv("SOCIAL_LATE_EVIDENCE_KEYS", approved);
  const read = (scope = locator) =>
    getDb().transaction((tx) => readSocialLateChallenge(tx, service, scope));
  const ingest = (envelope: unknown, scope = locator) =>
    getDb().transaction((tx) =>
      ingestSocialLateEvidence(tx, service, scope, envelope),
    );
  const challenge = await read();
  const [intent] = await job.attempts();
  expect(challenge).toMatchObject({
    ...locator,
    operationVersion: version,
    step: "checker:prepare",
    attempt: 1,
    attemptId: intent.attempt_id,
    requestedModelId: "vendor/check",
    settlementPolicyVersion: "v1",
  });
  const restart = async () => {
    await closeDb();
    vi.stubEnv("INTERNAL_JOB_TOKEN", randomUUID());
    const resolve = createSocialReconciler(
      getDb(),
      serviceCapabilityForCli("creative.jobs.run"),
    );
    return () => resolve(id, version);
  };
  const reviews = (workspaceId: string = id.workspaceId, after?: string) =>
    getDb().transaction((tx) =>
      listSocialSettlementReviews(tx, service, workspaceId, after),
    );
  return {
    ...job,
    authority,
    approved,
    challenge,
    ingest,
    read,
    restart,
    reviews,
  };
}

it.runIf(nativeEnabled)(
  "requires a scoped service, exact existing effect, and independently signed proof before recording a decision",
  async () => {
    await isolated(false, async (db, transport) => {
      const {
        service,
        authority,
        challenge,
        approved,
        read,
        ingest,
        locator,
        expectPending,
        attempts,
      } = await scenario(db, transport);
      const valid = authority.issue(challenge, absent);
      vi.stubEnv("INTERNAL_JOB_SCOPES", "billing.jobs.run");
      await expect(read()).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(ingest(valid)).rejects.toMatchObject({ code: "FORBIDDEN" });
      vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
      for (const field of [
        "workspaceId",
        "actorId",
        "operationId",
        "reservationId",
        "evidenceId",
      ] as const) {
        const other = { ...locator, [field]: randomUUID() };
        await expect(read(other)).rejects.toThrow();
        await expect(ingest(valid, other)).rejects.toThrow();
      }
      // A valid signature on a different operation, attempt or policy is
      // insufficient, even when produced by the approved signer.
      for (const field of [
        "inputHash",
        "requestHash",
        "lease",
        "attemptId",
        "step",
        "requestedModelId",
        "operationVersion",
        "settlementPolicyVersion",
      ] as const) {
        const mismatch = {
          ...challenge,
          [field]:
            field === "operationVersion"
              ? challenge.operationVersion + 1
              : randomUUID(),
        };
        await expect(
          ingest(authority.issue(mismatch, absent)),
        ).rejects.toThrow();
      }
      await expect(
        ingest(reviewer().issue(challenge, absent)),
      ).rejects.toThrow();
      await expect(
        ingest({ ...valid, outcome: observed("response") }),
      ).rejects.toThrow();
      const substituted = observed("response");
      substituted.observation.servedModelId = "other";
      await expect(
        ingest(authority.issue(challenge, substituted)),
      ).rejects.toThrow("SOCIAL_EVIDENCE_INVALID");
      for (const wrong of [
        { platform: "linkedin" },
        { modelVersion: "other" },
        { settlementPolicyVersion: "v2" },
      ]) {
        vi.stubEnv(
          "SOCIAL_LATE_EVIDENCE_KEYS",
          JSON.stringify([{ ...authority.config, ...wrong }]),
        );
        await expect(ingest(valid)).rejects.toThrow();
      }
      vi.stubEnv("SOCIAL_LATE_EVIDENCE_KEYS", approved);
      await expectPending();
      expect(await attempts()).toHaveLength(2);
      const { getDb } = await import("@/lib/db");
      const { ingestSocialLateEvidence } = await import(
        "./social-reconciliation"
      );
      await expect(
        getDb().transaction(async (tx) => {
          expect(
            await ingestSocialLateEvidence(tx, service, locator, valid),
          ).toBe("recorded");
          throw new Error("interrupted before commit");
        }),
      ).rejects.toThrow("interrupted before commit");
      expect(
        (await Promise.all([ingest(valid), ingest(valid)])).sort(),
      ).toEqual(["duplicate", "recorded"]);
      const { binding: _binding, ...record } = valid;
      expect(
        await db`select metadata from identity_audit_events where id=${locator.evidenceId} and workspace_id=${locator.workspaceId} and actor_kind='system'
        and action='creative.social_late_evidence.received' and target_type='social_operation' and target_id=${locator.operationId}`,
      ).toEqual([{ metadata: record }]);
      await expect(
        ingest(authority.issue(challenge, observed("response"))),
      ).rejects.toThrow();
      await expectPending();
      expect(transport).toHaveBeenCalledTimes(1);
    });
  },
  60000,
);

it.runIf(nativeEnabled)(
  "restarts after ingestion and releases a verified non-submission exactly once under the original policy",
  async () => {
    await isolated(false, async (db, transport) => {
      const {
        authority,
        challenge,
        ingest,
        history,
        reviews,
        locator,
        approved,
        restart,
        expectPending,
        hold,
        ledger,
        credits,
        attempts,
      } = await scenario(db, transport);
      expect(await reviews()).toEqual([
        {
          ...locator,
          operationVersion: challenge.operationVersion,
          status: "awaiting_proof",
        },
      ]);
      expect(await reviews(randomUUID())).toEqual([]);
      expect(await reviews(locator.workspaceId, locator.evidenceId)).toEqual(
        [],
      );
      const signed = authority.issue(challenge, absent);
      expect(await ingest(signed)).toBe("recorded");
      await expectPending();
      expect(await reviews()).toMatchObject([{ status: "proof_received" }]);
      // Discard the pool and credentials after the ingestion transaction
      // commits. The current deployment cannot substitute for missing history.
      vi.stubEnv("SOCIAL_SETTLEMENT_HISTORY", "[]");
      const unavailable = await restart();
      await expect(unavailable()).rejects.toThrow("SOCIAL_EVIDENCE_INVALID");
      await expectPending();
      expect(await attempts()).toHaveLength(2);
      vi.stubEnv("SOCIAL_SETTLEMENT_HISTORY", history);
      vi.stubEnv(
        "SOCIAL_LATE_EVIDENCE_KEYS",
        JSON.stringify([reviewer().config]),
      );
      const rotated = await restart();
      await expect(rotated()).rejects.toThrow("SOCIAL_EVIDENCE_INVALID");
      await expectPending();
      expect(await attempts()).toHaveLength(2);
      vi.stubEnv("SOCIAL_LATE_EVIDENCE_KEYS", approved);
      // In this disposable database, interrupt the final ledger write.
      // The new attempt and receipt must roll back with it.
      await db`alter table billing_ledger add constraint test_interrupt_release check (event_kind <> 'released')`;
      const interrupted = await restart();
      await expect(interrupted()).rejects.toThrow();
      await expectPending();
      expect(await attempts()).toHaveLength(2);
      await db`alter table billing_ledger drop constraint test_interrupt_release`;
      const resolve = await restart();
      const results = await Promise.allSettled([resolve(), resolve()]);
      expect(results.map((result) => result.status).sort()).toEqual([
        "fulfilled",
        "rejected",
      ]);
      const replay = await restart();
      await expect(replay()).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await reviews()).toEqual([]);
      expect(await hold()).toMatchObject([
        { state: "released", evidence_version: 1 },
      ]);
      expect(await ledger()).toEqual([
        { event_kind: "released" },
        { event_kind: "reserve" },
      ]);
      expect(await credits()).toEqual([
        { reserved: 0, captured: 0, available: 100 },
      ]);
      expect(await attempts()).toEqual(
        ["submission_intent", "provider_unknown", "known_not_submitted"].map(
          (outcome) => ({ attempt_id: challenge.attemptId, outcome }),
        ),
      );
      expect(transport).toHaveBeenCalledTimes(1);
    });
  },
  60000,
);

it.runIf(nativeEnabled).each(["response", "invalid_response"] as const)(
  "keeps the original hold visibly pending after a late %s with no delivered preparation",
  async (status) => {
    await isolated(false, async (db, transport) => {
      const {
        authority,
        challenge,
        ingest,
        restart,
        expectPending,
        attempts,
        reviews,
        id,
      } = await scenario(db, transport);
      const signed = authority.issue(challenge, observed(status));
      expect(await ingest(signed)).toBe("recorded");
      const resolve = await restart();
      await resolve();
      const replay = await restart();
      await expect(replay()).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expectPending();
      expect(await reviews()).toMatchObject([{ status: "policy_review" }]);
      expect(await attempts()).toEqual(
        [
          "submission_intent",
          "provider_unknown",
          status === "response" ? "response" : "known_invalid_response",
        ].map((outcome) => ({ attempt_id: challenge.attemptId, outcome })),
      );
      expect(
        await db`select state->>'phase' as phase,result from creative_social_text_operations where workspace_id=${id.workspaceId} and actor_id=${id.actorId} and operation_id=${id.operationId}`,
      ).toEqual([{ phase: "failed", result: null }]);
      expect(transport).toHaveBeenCalledTimes(1);
    });
  },
  60000,
);

it.runIf(nativeEnabled).each(["delivered", "confirmed_failure"] as const)(
  "lists an untagged %s receipt awaiting historical verification without affecting the hold",
  async (outcome) => {
    await isolated(false, async (db, transport) => {
      const { id, service, command, version } = await queuePreparation(db);
      const { getDb } = await import("@/lib/db");
      const { socialWorkerRuntime } = await import("./runtime");
      const { listSocialSettlementReviews } = await import(
        "./social-reconciliation"
      );
      // Stop at receipt issuance, before the worker can ask Billing to settle.
      if (outcome === "delivered") {
        transport.mockResolvedValueOnce(response("prepare", []));
        await socialWorkerRuntime(service, "x").runner.runStep(id);
      } else {
        await command("cancel", id.operationId, { version });
      }
      vi.stubEnv("SOCIAL_SETTLEMENT_HISTORY", "[]");
      vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "rotated");
      const [receipt] =
        await db`SELECT evidence_id,reservation_id,operation_version,outcome
        FROM creative_social_delivery_receipts WHERE workspace_id=${id.workspaceId}
          AND actor_id=${id.actorId} AND operation_id=${id.operationId}`;
      expect(receipt.outcome).toBe(outcome);
      const reviews = (workspaceId: string = id.workspaceId, after?: string) =>
        getDb().transaction((tx) =>
          listSocialSettlementReviews(tx, service, workspaceId, after),
        );
      expect(await reviews()).toEqual([
        {
          ...id,
          evidenceId: receipt.evidence_id,
          reservationId: receipt.reservation_id,
          operationVersion: receipt.operation_version,
          status: "verification_pending",
        },
      ]);
      expect(await reviews(randomUUID())).toEqual([]);
      expect(await reviews(id.workspaceId, receipt.evidence_id)).toEqual([]);
      vi.stubEnv("INTERNAL_JOB_SCOPES", "billing.jobs.run");
      await expect(reviews()).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(
        await db`SELECT state,reconciliation_reason FROM billing_operations WHERE id=${receipt.reservation_id}`,
      ).toEqual([{ state: "reserved", reconciliation_reason: null }]);
      expect(
        await db`SELECT event_kind FROM billing_ledger WHERE operation_id=${receipt.reservation_id}`,
      ).toEqual([{ event_kind: "reserve" }]);
      expect(transport).toHaveBeenCalledTimes(outcome === "delivered" ? 1 : 0);
    });
  },
  60000,
);
