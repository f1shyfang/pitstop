import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { vector } from "@electric-sql/pglite-pgvector";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { AppDb, AppTx } from "@/lib/db";
import { migratePGliteCanonical } from "@/test/pglite-canonical-migrations";
import type { Operation } from "../domain/operations";
import type { ResponseObservation } from "./ai";
import { socialOperationBindings } from "./schema";
import {
  createSocialReceipts,
  historicalSocialReceipts,
} from "./social-receipts";

const pg = new PGlite({ extensions: { pgcrypto, vector } });
const db = drizzle(pg) as unknown as AppDb;
const workspaceId = randomUUID(),
  actorId = randomUUID();
const policy = {
  settlementPolicyVersion: "approved-test",
  stagePlanVersion: "social-text-v1",
  manifest: {
    version: "models-1",
    generationId: "test/writer",
    generationServedId: "writer",
    checkerId: "test/checker",
    checkerServedId: "checker",
    embeddingId: "test/vector",
    embeddingServedId: "vector",
  },
};
const store = createSocialReceipts(policy);
beforeAll(async () => {
  await migratePGliteCanonical(pg, {
    migrationsFolder: fileURLToPath(
      new URL("../../../../../drizzle/", import.meta.url),
    ),
  });
  await pg.exec(`BEGIN; INSERT INTO users(id) VALUES ('${actorId}');
    INSERT INTO identity_workspaces(id,owner_user_id,name) VALUES ('${workspaceId}','${actorId}','test');
    INSERT INTO identity_memberships(workspace_id,user_id) VALUES ('${workspaceId}','${actorId}'); COMMIT;`);
}, 30000);
afterAll(() => pg.close());

const preparation = {
  preparation: {
    conflictsCompleted: true,
    relevanceCompleted: true,
    conflicts: [],
    relevance: [],
  },
};
const reviewed = {
  candidates: ["one", "two"].map((id) => ({
    ref: { id },
    canonicalId: id,
    authorId: "author",
  })),
  preparation: {
    ...preparation.preparation,
    relevance: ["one", "two"].map((exampleId) => ({
      exampleId,
      topic: "direct",
      audience: "same",
      objective: "same",
    })),
  },
};
const validation = { signature: "a".repeat(64), findings: [] };
async function fixture(
  tx: AppTx,
  purpose: "prepare" | "full" | "recovery_prepare" = "prepare",
  mode: "rag" | "brand_only" = "brand_only",
) {
  const id = { workspaceId, actorId, operationId: randomUUID() };
  const reservationId = randomUUID(),
    inputHash = "b".repeat(64),
    requestHash = "c".repeat(64);
  const request = {
    operationId: id.operationId,
    purpose,
    contextId: "ctx",
    inputHash,
    ...(purpose === "recovery_prepare"
      ? {
          use: "revision_recovery" as const,
          target: {
            revisionId: "r",
            variantId: "v",
            textHash: "a".repeat(64),
            selectionVersion: 1,
          },
        }
      : { use: "generation" as const, target: null }),
  };
  const state: Operation = {
    id: id.operationId,
    version: 1,
    purpose,
    phase: "generating",
    checks: {},
    admitted: [],
    deadline: Date.now() + 60000,
    lease: "",
  };
  await tx.insert(socialOperationBindings).values({
    ...id,
    ...request,
    clerkUserId: "clerk",
    membershipId: randomUUID(),
    permissionVersion: 1,
    datasetWorkspaceId: randomUUID(),
    bindingVersion: 1,
    membershipVersion: 1,
    briefId: "brief",
    briefRevision: "1",
    briefHeadVersion: 1,
    platform: "x",
    subject: { brandId: "b", productId: null, speakerId: null },
    mode,
    requestHash,
    modelManifestVersion: policy.manifest.version,
    stagePlanVersion: policy.stagePlanVersion,
    policyVersion: "1",
    quoteId: randomUUID(),
    reservationId,
  });
  await tx.execute(sql`INSERT INTO creative_social_text_operations(workspace_id,actor_id,operation_id,request,state,reservation_id)
    VALUES(${workspaceId},${actorId},${id.operationId},${JSON.stringify(request)},${JSON.stringify(state)},${reservationId})`);
  const observations: {
    step: string;
    attempt: number;
    observation: ResponseObservation;
  }[] = [];
  async function save(result: unknown = null) {
    state.version++;
    await tx.execute(sql`UPDATE creative_social_text_operations SET state=${JSON.stringify(state)}, observations=${JSON.stringify(observations)},
      result=${result === null ? null : JSON.stringify(result)} WHERE operation_id=${id.operationId}`);
  }
  async function intent(step: string, recovery = false) {
    state.lease = randomUUID();
    const admitted = {
      step,
      attempt: recovery ? 2 : 1,
      recovery,
      outcome: "submission_intent" as const,
    };
    state.admitted.push(admitted);
    await save();
    return store.recordAttempt(tx, id, state.version, admitted);
  }
  async function respond(
    outcome: Operation["admitted"][number]["outcome"] = "response",
    override?: Partial<ResponseObservation>,
  ) {
    const entry = state.admitted.at(-1);
    if (!entry) throw new Error("no intent");
    entry.outcome = outcome;
    const served = entry.step.startsWith("embedding:")
      ? "vector"
      : entry.step.startsWith("generator:")
        ? "writer"
        : "checker";
    const observation =
      outcome === "response" || outcome === "known_invalid_response"
        ? {
            modelId: `test/${served}`,
            servedModelId: served,
            responseId: randomUUID(),
            inputTokens: 10,
            outputTokens: 3,
            ...override,
          }
        : undefined;
    if (observation)
      observations.push({
        step: entry.step,
        attempt: entry.attempt,
        observation,
      });
    await save();
    return store.recordAttempt(tx, id, state.version, {
      ...entry,
      observation,
    });
  }
  async function finish(phase: Operation["phase"], result: unknown = null) {
    state.phase = phase;
    await save(result);
    return store.issue(tx, id, state.version);
  }
  return {
    id,
    reservationId,
    state,
    intent,
    respond,
    finish,
    save,
    requestHash,
  };
}

it("requires a server-approved model and policy", () => {
  expect(() =>
    createSocialReceipts({ ...policy, settlementPolicyVersion: "" }),
  ).toThrow();
  expect(() =>
    createSocialReceipts({
      ...policy,
      manifest: { ...policy.manifest, checkerServedId: "" },
    }),
  ).toThrow();
});

it("validates RAG embedding, invalid response, one safe recovery and immutable attempt links", async () => {
  const locator = await db.transaction(async (tx) => {
    const f = await fixture(tx, "prepare", "rag");
    await f.intent("embedding:query");
    await f.respond();
    await f.intent("checker:prepare");
    await f.respond("known_invalid_response");
    await f.intent("checker:prepare", true);
    await f.respond();
    const receipt = await f.finish("completed", reviewed);
    expect(receipt.outcome).toBe("delivered");
    expect(receipt.attemptIds).toHaveLength(3);
    expect(await store.issue(tx, f.id, f.state.version)).toEqual(receipt);
    expect(await store.resolveEvidence(tx, receipt.evidenceId)).toEqual({
      evidenceId: receipt.evidenceId,
      reservationId: f.reservationId,
      requestHash: f.requestHash,
      outcome: "delivered",
    });
    return {
      ...f.id,
      reservationId: f.reservationId,
      evidenceId: receipt.evidenceId,
    };
  });
  await db.transaction(async (tx) => {
    expect(await store.resolveEvidence(tx, locator.evidenceId)).toBeNull();
    for (const field of Object.keys(locator)) {
      await expect(
        store.lockEvidence(tx, { ...locator, [field]: randomUUID() }),
      ).rejects.toThrow();
    }
    await expect(
      createSocialReceipts({
        ...policy,
        settlementPolicyVersion: "changed",
      }).lockEvidence(tx, locator),
    ).rejects.toThrow();
    const approved = { platform: "x", ...policy };
    const historical = () =>
      historicalSocialReceipts(
        "x",
        policy.manifest.version,
        policy.stagePlanVersion,
        policy.settlementPolicyVersion,
      );
    try {
      for (const records of [
        [],
        [approved, approved],
        [{ ...approved, platform: "linkedin" }],
      ]) {
        vi.stubEnv("SOCIAL_SETTLEMENT_HISTORY", JSON.stringify(records));
        expect(historical).toThrow("SOCIAL_EVIDENCE_INVALID");
      }
      vi.stubEnv(
        "SOCIAL_SETTLEMENT_HISTORY",
        JSON.stringify([
          {
            ...approved,
            manifest: { ...approved.manifest, checkerServedId: "unapproved" },
          },
        ]),
      );
      await expect(historical().lockEvidence(tx, locator)).rejects.toThrow(
        "SOCIAL_EVIDENCE_INVALID",
      );
      vi.stubEnv("SOCIAL_SETTLEMENT_HISTORY", JSON.stringify([approved]));
      const previous = historical();
      await previous.lockEvidence(tx, locator);
      expect(
        (await previous.resolveEvidence(tx, locator.evidenceId))?.outcome,
      ).toBe("delivered");
    } finally {
      vi.unstubAllEnvs();
    }
    await store.lockEvidence(tx, locator);
    expect((await store.resolveEvidence(tx, locator.evidenceId))?.outcome).toBe(
      "delivered",
    );
    await tx.execute(
      sql`DELETE FROM creative_social_delivery_attempts WHERE evidence_id=${locator.evidenceId}`,
    );
    expect(await store.resolveEvidence(tx, locator.evidenceId)).toBeNull();
  });
});
it("requires all three independent checker results even with generated variants and completed phase", async () => {
  await db.transaction(async (tx) => {
    for (const count of [0, 2, 3]) {
      const f = await fixture(tx, "full");
      await f.intent("generator:full");
      await f.respond();
      const variants = ["a", "b", "c"].map((revisionId) => ({
        revisionId,
        validation,
      }));
      f.state.checks = { a: "valid", b: "valid", c: "valid" };
      f.state.phase = "validating";
      for (const v of variants.slice(0, count)) {
        await f.intent(`checker:${v.revisionId}`);
        await f.respond();
      }
      expect((await f.finish("completed", { variants })).outcome).toBe(
        count === 3 ? "delivered" : "unknown",
      );
    }
  });
});
it("keeps an unresolved cancellation pending and rejects its stale evidence after a late result", async () => {
  await db.transaction(async (tx) => {
    const f = await fixture(tx);
    const intent = await f.intent("checker:prepare");
    await f.respond("provider_unknown");
    const early = await f.finish("cancelled");
    expect(early.outcome).toBe("unknown");
    const late = await f.respond();
    expect(late.attemptId).toBe(intent.attemptId);
    expect(await store.resolveEvidence(tx, early.evidenceId)).toBeNull();
    const final = await store.issue(tx, f.id, f.state.version);
    expect(final.outcome).toBe("confirmed_failure");
    expect(final.evidenceId).not.toBe(early.evidenceId);
    expect(await store.resolveEvidence(tx, final.evidenceId)).toMatchObject({
      outcome: "unknown",
    });
  });
});
it.each([false, true])(
  "keeps the original output observation across a redacted late result (had result %s)",
  async (hadResult) => {
    await db.transaction(async (tx) => {
      const f = await fixture(tx);
      await f.intent("checker:prepare");
      await f.respond("provider_unknown");
      await f.finish("reconciliation_pending", hadResult ? preparation : null);
      await tx.execute(sql`UPDATE creative_social_text_operations SET result=NULL
        WHERE workspace_id=${workspaceId} AND actor_id=${actorId} AND operation_id=${f.id.operationId}`);
      f.state.stageEvidence = { "checker:prepare": "late_evidence" };
      await f.respond("known_not_submitted");
      const late = await f.finish("cancelled");
      expect(late.outcome).toBe("confirmed_failure");
      expect(await store.resolveEvidence(tx, late.evidenceId)).toMatchObject({
        outcome: hadResult ? "unknown" : "confirmed_failure",
      });
    });
  },
);

it("rejects fabricated checker outcomes, invalid identities and leases", async () => {
  await db.transaction(async (tx) => {
    for (const mismatch of [
      "lease",
      "identity",
      "missingIntent",
      "missingResponse",
    ]) {
      const f = await fixture(tx);
      if (mismatch === "missingIntent")
        f.state.admitted.push({
          step: "checker:prepare",
          attempt: 1,
          outcome: "submission_intent",
          recovery: false,
        });
      else await f.intent("checker:prepare");
      if (mismatch === "lease") f.state.lease = randomUUID();
      await expect(
        f.respond(
          "response",
          mismatch === "identity"
            ? { servedModelId: "other" }
            : mismatch === "missingResponse"
              ? { responseId: null }
              : {},
        ),
      ).rejects.toThrow();
    }
  });
});
it("rejects a missing RAG embedding and ambiguous retry", async () => {
  await db.transaction(async (tx) => {
    const f = await fixture(tx, "prepare", "rag");
    await expect(f.intent("checker:prepare")).rejects.toThrow();
    const g = await fixture(tx);
    await g.intent("checker:prepare");
    await g.respond("provider_unknown");
    await expect(g.intent("checker:prepare", true)).rejects.toThrow();
  });
});

it("charges only positive preparations, even when the legacy delivery receipt records a completed checker", async () => {
  await db.transaction(async (tx) => {
    for (const mode of ["brand_only", "rag"] as const) {
      for (const decision of [
        "positive",
        "negative_preparation",
        "conflict",
        "insufficient",
      ] as const) {
        if (decision === "insufficient" && mode !== "rag") continue;
        const f = await fixture(tx, "prepare", mode);
        if (mode === "rag") {
          await f.intent("embedding:query");
          await f.respond();
        }
        await f.intent("checker:prepare");
        await f.respond();
        if (decision === "negative_preparation")
          f.state.stageEvidence = { "checker:prepare": "negative_preparation" };
        const result = mode === "rag" ? reviewed : preparation;
        const receipt = await f.finish(
          "completed",
          decision === "conflict"
            ? {
                preparation: {
                  ...result.preparation,
                  conflicts: [{ verdict: "uncertain" }],
                },
              }
            : decision === "insufficient"
              ? preparation
              : result,
        );
        expect(receipt.outcome).toBe("delivered");
        expect(
          await store.resolveEvidence(tx, receipt.evidenceId),
        ).toMatchObject({
          outcome: decision === "positive" ? "delivered" : "unknown",
        });
      }
    }
  });
});
it("keeps blocked or incomplete sets pending without fabricating checker success", async () => {
  await db.transaction(async (tx) => {
    for (const reason of [
      "local_block",
      "recovery_exhausted",
      "local_preflight_failure",
      "blocked",
    ] as const) {
      const f = await fixture(tx, "full");
      await f.intent("generator:full");
      await f.respond();
      f.state.phase = "validating";
      f.state.checks = {
        a: "valid",
        b: "valid",
        c:
          reason === "blocked" || reason === "local_block"
            ? "blocked"
            : "unavailable",
      };
      if (reason !== "blocked") f.state.stageEvidence = { "checker:c": reason };
      for (const id of reason === "blocked" ? ["a", "b", "c"] : ["a", "b"]) {
        await f.intent(`checker:${id}`);
        await f.respond();
      }
      const variants = ["a", "b", "c"].map((revisionId) => ({
        revisionId,
        validation: { ...validation, findings: revisionId === "c" ? [{}] : [] },
      }));
      const receipt = await f.finish("completed", { variants });
      expect(receipt.attemptIds).toHaveLength(reason === "blocked" ? 4 : 3);
      expect(await store.resolveEvidence(tx, receipt.evidenceId)).toMatchObject(
        { outcome: "unknown" },
      );
    }
  });
});
it("distinguishes verified failure without submission from late responses, exhausted and partial work", async () => {
  await db.transaction(async (tx) => {
    for (const decision of [
      "late_response",
      "late_invalid",
      "late_unsubmitted",
      "exhausted",
      "preflight",
      "partial",
      "blocked",
    ] as const) {
      const f = await fixture(tx, decision === "partial" ? "full" : "prepare");
      if (decision === "partial") {
        await f.intent("generator:full");
        await f.respond();
      } else if (decision === "preflight" || decision === "blocked") {
        f.state.stageEvidence = {
          "checker:prepare":
            decision === "blocked" ? "local_block" : "local_preflight_failure",
        };
      } else {
        await f.intent("checker:prepare");
        if (decision === "exhausted") {
          await f.respond("known_invalid_response");
          await f.intent("checker:prepare", true);
          await f.respond("known_invalid_response");
          f.state.stageEvidence = { "checker:prepare": "recovery_exhausted" };
        } else {
          await f.respond("provider_unknown");
          const fence = await f.finish("reconciliation_pending");
          expect(
            await store.resolveEvidence(tx, fence.evidenceId),
          ).toMatchObject({ outcome: "unknown" });
          f.state.stageEvidence = { "checker:prepare": "late_evidence" };
          await f.respond(
            decision === "late_response"
              ? "response"
              : decision === "late_invalid"
                ? "known_invalid_response"
                : "known_not_submitted",
          );
        }
      }
      const receipt = await f.finish("failed");
      expect(receipt.outcome).toBe("confirmed_failure");
      expect(await store.resolveEvidence(tx, receipt.evidenceId)).toMatchObject(
        {
          outcome: ["preflight", "late_unsubmitted"].includes(decision)
            ? "confirmed_failure"
            : "unknown",
        },
      );
    }
  });
});
it("rejects policy changes between a fenced intent and the next receipt", async () => {
  await db.transaction(async (tx) => {
    const f = await fixture(tx);
    await f.intent("checker:prepare");
    await f.respond("provider_unknown");
    await f.finish("reconciliation_pending");
    await f.respond("known_not_submitted");
    f.state.phase = "failed";
    await f.save();
    const changed = createSocialReceipts({
      ...policy,
      settlementPolicyVersion: "new",
    });
    await expect(changed.issue(tx, f.id, f.state.version)).rejects.toThrow(
      "SOCIAL_EVIDENCE_INVALID",
    );
  });
});

it("never upgrades a legacy negative preparation after an erasure has removed its conflicts", async () => {
  await db.transaction(async (tx) => {
    const f = await fixture(tx);
    await f.intent("checker:prepare");
    await f.respond();
    const receipt = await f.finish("completed", {
      preparation: {
        ...preparation.preparation,
        conflicts: [{ verdict: "conflict" }],
      },
    });
    expect(await store.resolveEvidence(tx, receipt.evidenceId)).toMatchObject({
      outcome: "unknown",
    });
    await tx.execute(sql`INSERT INTO creative_social_replay_tombstones(workspace_id,actor_id,operation_id,input_hash,erased)
     VALUES(${workspaceId},${actorId},${f.id.operationId},${receipt.inputHash},true)`);
    await tx.execute(sql`UPDATE creative_social_text_operations SET result=${JSON.stringify(preparation)}
     WHERE operation_id=${f.id.operationId}`);
    expect(await store.resolveEvidence(tx, receipt.evidenceId)).toMatchObject({
      outcome: "unknown",
    });
  });
});

it("requires sufficient distinct examples and preserves every permitted recovery candidate", async () => {
  await db.transaction(async (tx) => {
    for (const decision of [
      "positive",
      "duplicate",
      "missing",
      "author-limit",
    ] as const) {
      const f = await fixture(tx, "recovery_prepare", "rag");
      await f.intent("checker:prepare");
      await f.respond();
      const result = structuredClone(reviewed);
      if (decision === "duplicate") result.candidates[1].canonicalId = "one";
      if (decision === "missing") result.candidates.pop();
      if (decision === "author-limit") {
        result.candidates.push({
          ref: { id: "three" },
          canonicalId: "three",
          authorId: "author",
        });
        result.preparation.relevance.push({
          ...result.preparation.relevance[0],
          exampleId: "three",
        });
      }
      const receipt = await f.finish("completed", result);
      expect(await store.resolveEvidence(tx, receipt.evidenceId)).toMatchObject(
        { outcome: decision === "positive" ? "delivered" : "unknown" },
      );
    }
  });
});
