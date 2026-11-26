import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { appendAuditReturningId } from "@/lib/audit";
import type { Actor } from "@/lib/auth/actor";
import {
  requireWorkspaceInTransaction,
  withWorkspaceMutationInDb,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  type ServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { createCreativePilotStorageOpeningCollector } from "@/modules/creative/infrastructure/media/pilot-storage-opening";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  recordPilotOwnerEnrollmentIntentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { ensurePublishingAuditActionsRegistered } from "@/modules/publishing/infrastructure/audit";
import { createPilotPublishingConnectionOpeningCollector } from "@/modules/publishing/infrastructure/pilot-connection-opening";
import source from "@/modules/publishing/infrastructure/pilot-connection-opening-source.json";
import { PilotOAuthRepository } from "@/modules/publishing/infrastructure/pilot-oauth-repository";
import type {
  PilotConnectionBinding,
  PilotConnectionOwnerScope,
  PilotConnectionStart,
  PreparedPilotConnection,
} from "../application/pilot-publishing-connection-contract";
import {
  beginPilotEnrollmentInTransaction,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "../application/pilot-service";
import {
  createPilotPublishingConnectionFactory,
  derivePilotPublishingCommandDigest,
  derivePilotPublishingDisconnectDigest,
  derivePilotPublishingSessionBinding,
} from "./pilot-publishing-connection-runtime";
import { grantPilotWorkspaceInTransaction } from "./pilot-repository";

const url = process.env.PILOT_CONNECTION_TEST_DATABASE_URL;
const native = url ? describe : describe.skip;
native(
  "genuine pilot Publishing factory and explicit opening on native PostgreSQL",
  () => {
    let h: ResearchFixture;
    const factory = createPilotPublishingConnectionFactory();
    beforeAll(async () => {
      if (!url)
        throw new Error("explicit isolated connections database required");
      h = await openResearchFixture(url);
      ensurePublishingAuditActionsRegistered();
      vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "native-retained");
      vi.stubEnv(
        "PUBLISHING_KEYRING_KEYS",
        JSON.stringify({
          "native-retained": Buffer.alloc(32, 47).toString("base64"),
        }),
      );
      vi.stubEnv(
        "INTERNAL_JOB_SCOPES",
        "intelligence.jobs.run,publishing.jobs.run",
      );
    }, 120000);
    afterAll(async () => {
      if (h) await h.close();
    });
    async function recover(
      f: Awaited<ReturnType<ResearchFixture["ownerFixture"]>>,
    ) {
      return withWorkspaceMutationInDb(
        h.db,
        f.actor as Actor,
        f.workspaceId,
        "owner",
        (tx, current) =>
          factory.recoverOpeningInTransaction(tx, current, {
            operationId: randomUUID(),
            expectedSnapshotSequence: "1",
            disclosureVersion: "current-publishing-connections-v1",
          }),
      );
    }
    async function start(
      f: Awaited<ReturnType<ResearchFixture["ownerFixture"]>>,
      requestKey: string = randomUUID(),
      identity:
        | { mode: "connect"; connectionId: string }
        | {
            mode: "refresh" | "restore";
            connectionId: string;
            expectedAccountRevision: string;
          } = { mode: "connect", connectionId: randomUUID() },
    ) {
      return withWorkspaceMutationInDb(
        h.db,
        f.actor as Actor,
        f.workspaceId,
        "owner",
        (tx, current) =>
          factory.withOwnerInTransaction(tx, current, async (scope) => {
            const input: PilotConnectionStart = {
              operationId: randomUUID(),
              flowId: randomUUID(),
              ...identity,
              provider: "youtube",
              requestKey,
              requestDigest: (
                await derivePilotPublishingCommandDigest(current, {
                  ...identity,
                  provider: "youtube",
                })
              ).hash,
              sessionBindingHash: (
                await derivePilotPublishingSessionBinding(current)
              ).hash,
              sessionBindingKeyId: "native-retained",
            };
            const prepared = await scope.prepareStartInTransaction(
              tx,
              current,
              input,
            );
            if (prepared.state !== "prepared") return prepared;
            await new PilotOAuthRepository(tx, f.workspaceId).insertFlow({
              binding: prepared.binding,
              provider: "youtube",
              stateHash: randomUUID(),
              expiresAt: new Date(Date.now() + 600000).toISOString(),
              sessionHash: input.sessionBindingHash,
              sessionKeyId: input.sessionBindingKeyId,
              requestKey,
              encryptedResponse: Buffer.alloc(29, 1),
              responseKeyId: "native-retained",
            });
            const audit = await appendAuditReturningId(tx, {
              workspaceId: current.workspaceId,
              actorUserId: current.actor.userId,
              actorKind: "user",
              action: "publishing.connection.pilot_started",
              targetType: "oauth_flow",
              targetId: prepared.binding.flowId,
              metadata: { mode: input.mode },
            });
            const proof = await scope.verifyStartInTransaction(
              tx,
              current,
              prepared.prepared,
              audit,
            );
            return {
              state: "started" as const,
              binding: prepared.binding,
              receipt: await scope.commitStartInTransaction(
                tx,
                current,
                prepared.prepared,
                proof,
              ),
            };
          }),
      );
    }
    async function disconnectOpeningAccount(
      f: Awaited<ReturnType<ResearchFixture["ownerFixture"]>>,
      accountId: string,
      keyId: string,
    ) {
      return withWorkspaceMutationInDb(
        h.db,
        f.actor as Actor,
        f.workspaceId,
        "owner",
        (tx, current) =>
          factory.withOwnerInTransaction(tx, current, async (scope) => {
            const original = await scope.readAccountBindingInTransaction(
              tx,
              current,
              accountId,
            );
            if (!original) throw new Error("missing actual opening binding");
            expect(original).toMatchObject({
              workspaceId: f.workspaceId,
              connectionId: accountId,
              reservationId: null,
              generation: "1",
              accountRevision: "1",
            });
            const repo = new PilotOAuthRepository(tx, f.workspaceId),
              account = await repo.account(accountId);
            if (!account) throw new Error("missing actual account");
            const session = await derivePilotPublishingSessionBinding(current),
              digest = await derivePilotPublishingDisconnectDigest(current, {
                connectionId: accountId,
                expectedAccountRevision: "1",
              });
            if (account.credentialId)
              await repo.revokeCredential(
                account.provider,
                account.id,
                account.credentialId,
              );
            await repo.disableAccount(account);
            const audit = await appendAuditReturningId(tx, {
              workspaceId: current.workspaceId,
              actorUserId: current.actor.userId,
              actorKind: "user",
              action: "publishing.connection.changed",
              targetType: "account",
              targetId: accountId,
              metadata: { state: "disabled" },
            });
            const resultId = randomUUID();
            await repo.insertResult({
              id: resultId,
              workspace_id: f.workspaceId,
              operation_id: randomUUID(),
              connection_id: accountId,
              flow_id: null,
              grant_id: original.grantId,
              allocation_id: original.allocationId,
              generation: original.generation,
              reservation_id: null,
              actor_id: current.actor.userId,
              authority: "owner",
              session_hash: session.hash,
              session_key_id: keyId,
              kind: "disconnect",
              reason: "local_disconnected",
              source_flow_revision: null,
              flow_revision: null,
              source_flow_status: null,
              exchange_fence: null,
              provider_outcome_hash: null,
              previous_account_revision: "1",
              account_revision: "2",
              provider_subject_hash: null,
              credential_id: null,
              candidate_credential_id: null,
              previous_credential_id: account.credentialId,
              request_key: randomUUID(),
              request_digest: digest.hash,
              intent_hash: original.intentHash,
              audit_id: audit,
              effect_id: randomUUID(),
            });
            const proof = await scope.verifyResultInTransaction(tx, current, {
              workspaceId: f.workspaceId,
              connectionId: accountId,
              resultId,
              expectedAllocationGeneration: "1",
            });
            return scope.applyResultInTransaction(tx, current, proof);
          }),
      );
    }
    async function counts(workspaceId: string) {
      const [r] =
        await h.client`SELECT (SELECT count(*)::int FROM billing_pilot_reservations WHERE workspace_id=${workspaceId}) reservations,(SELECT count(*)::int FROM publishing_connections_oauth WHERE workspace_id=${workspaceId}) flows,(SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${workspaceId}) audits,(SELECT count(*)::int FROM billing_pilot_capacity_effects WHERE workspace_id=${workspaceId}) effects`;
      return r;
    }
    async function ledgerHash(workspaceId: string) {
      const [row] = await h.client`SELECT encode(digest(jsonb_build_object(
        'grants',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM billing_pilot_grants t WHERE workspace_id=${workspaceId}),
        'usage',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.meter) FROM billing_pilot_usage t WHERE workspace_id=${workspaceId}),
        'reservations',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM billing_pilot_reservations t WHERE workspace_id=${workspaceId}),
        'lines',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.reservation_id,t.meter) FROM billing_pilot_reservation_lines t WHERE workspace_id=${workspaceId}),
        'allocations',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM billing_pilot_resource_allocations t WHERE workspace_id=${workspaceId}),
        'generations',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.allocation_id,t.generation) FROM billing_pilot_allocation_generations t WHERE workspace_id=${workspaceId}),
        'effects',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM billing_pilot_capacity_effects t WHERE workspace_id=${workspaceId}),
        'bindings',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM billing_pilot_capacity_request_bindings t WHERE workspace_id=${workspaceId}),
        'headers',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM billing_pilot_opening_headers t WHERE workspace_id=${workspaceId}),
        'snapshots',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.header_id,t.meter) FROM billing_pilot_opening_meter_snapshots t WHERE workspace_id=${workspaceId}),
        'entries',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.header_id,t.meter,t.entry_ordinal) FROM billing_pilot_opening_entries t WHERE workspace_id=${workspaceId}),
        'audit',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM identity_audit_events t WHERE workspace_id=${workspaceId})
      )::text,'sha256'),'hex') AS hash`;
      return String(row.hash);
    }
    it("real enrollment fully scans both empty stages before proving zero", async () => {
      const actor = {
          userId: randomUUID(),
          clerkUserId: `connection-enrollment-${randomUUID()}`,
          sessionId: "native-session",
        } as Actor,
        workspaceId = randomUUID();
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${actor.userId},${actor.clerkUserId})`;
      await h.client.begin(async (tx) => {
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Native opening',${actor.userId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${actor.userId})`;
      });
      await h.db.transaction(async (tx: AppTx) => {
        const enrollment = await beginPilotEnrollmentInTransaction(tx, actor),
          current = await requireWorkspaceInTransaction(
            tx,
            actor,
            workspaceId,
            "owner",
          ),
          operationId = randomUUID();
        await recordPilotOwnerEnrollmentIntentInTransaction(
          tx,
          actor,
          workspaceId,
          operationId,
          {
            policyVersion: PILOT_POLICY_VERSION,
            policyHash: PILOT_POLICY_HASH,
            disclosureVersion: PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
          },
        );
        await grantPilotWorkspaceInTransaction(
          tx,
          current,
          { source: "owner_enrollment", operationId },
          enrollment,
          {
            "storage.bytes": createCreativePilotStorageOpeningCollector(),
            "publishing.connections":
              createPilotPublishingConnectionOpeningCollector(source.sha256),
          },
        );
        expect(
          await factory.readOpeningInTransaction(tx, current),
        ).toMatchObject({
          state: "verified",
          used: "0",
          held: "0",
          snapshotSequence: "1",
        });
      });
      const [header] =
        await h.client`SELECT provenance->'stage_manifests'->'publishing.connections' AS stages FROM billing_pilot_opening_headers WHERE workspace_id=${workspaceId}`;
      expect(header.stages).toEqual([
        {
          sourceKind: "publishing_account",
          entryCount: 0,
          firstSourceId: null,
          lastSourceId: null,
          exhausted: true,
        },
        {
          sourceKind: "publishing_oauth_flow",
          entryCount: 0,
          firstSourceId: null,
          lastSourceId: null,
          exhausted: true,
        },
      ]);
    });
    it("read and blocked start preserve unavailable baseline; explicit recovery advances only Publishing", async () => {
      const f = await h.ownerFixture(),
        before = await counts(f.workspaceId);
      const ledgerBefore = await ledgerHash(f.workspaceId);
      const oldPointers =
        await h.client`SELECT meter,opening_header_id,opening_meter_sequence::text FROM billing_pilot_usage WHERE workspace_id=${f.workspaceId} AND meter<>'publishing.connections' ORDER BY meter`;
      await withWorkspaceMutationInDb(
        h.db,
        f.actor as Actor,
        f.workspaceId,
        "owner",
        async (tx, current) =>
          expect(
            await factory.readOpeningInTransaction(tx, current),
          ).toMatchObject({
            state: "unavailable",
            used: null,
            held: null,
            snapshotSequence: "1",
          }),
      );
      expect(await start(f)).toMatchObject({
        state: "blocked",
        reason: "unavailable_baseline",
      });
      expect(await counts(f.workspaceId)).toEqual(before);
      expect(await ledgerHash(f.workspaceId)).toBe(ledgerBefore);
      expect(await recover(f)).toMatchObject({
        state: "verified",
        used: "0",
        held: "0",
        snapshotSequence: "2",
      });
      expect(
        await h.client`SELECT meter,opening_header_id,opening_meter_sequence::text FROM billing_pilot_usage WHERE workspace_id=${f.workspaceId} AND meter<>'publishing.connections' ORDER BY meter`,
      ).toEqual(oldPointers);
    });
    it("fifth and sixth concurrent starts share the real five used-plus-held slots", async () => {
      const f = await h.ownerFixture();
      await recover(f);
      const results = await Promise.all(
        Array.from({ length: 6 }, () => start(f)),
      );
      expect(results.filter((r) => r.state === "started")).toHaveLength(5);
      expect(results.filter((r) => r.state === "blocked")).toEqual([
        { state: "blocked", reason: "exhausted" },
      ]);
      const [usage] =
        await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${f.workspaceId} AND meter='publishing.connections'`;
      expect(usage).toEqual({ used: "0", held: "5" });
      expect(await counts(f.workspaceId)).toMatchObject({
        reservations: 5,
        flows: 5,
        effects: 0,
      });
      const saved = results.find((r) => r.state === "started");
      if (saved?.state !== "started") throw new Error("missing genuine start");
      const [flow] =
        await h.client`SELECT pilot_request_key FROM publishing_connections_oauth WHERE id=${saved.binding.flowId}`;
      expect(await start(f, String(flow.pilot_request_key))).toMatchObject({
        state: "replayed",
        binding: saved.binding,
        resultId: null,
      });
      expect(await counts(f.workspaceId)).toMatchObject({
        reservations: 5,
        flows: 5,
        effects: 0,
      });
    });
    it("private handle, exact transaction and scope lifetime failures roll back holds", async () => {
      const f = await h.ownerFixture();
      await recover(f);
      const before = await counts(f.workspaceId);
      let leaked: PilotConnectionOwnerScope | undefined;
      await expect(
        withWorkspaceMutationInDb(
          h.db,
          f.actor as Actor,
          f.workspaceId,
          "owner",
          (tx, current) =>
            factory.withOwnerInTransaction(tx, current, async (scope) => {
              leaked = scope;
              await scope.verifyStartInTransaction(
                tx,
                current,
                {} as PreparedPilotConnection,
                randomUUID(),
              );
            }),
        ),
      ).rejects.toThrow();
      expect(await counts(f.workspaceId)).toEqual(before);
      if (!leaked) throw new Error("missing captured scope");
      const closedScope = leaked;
      await expect(
        h.db.transaction((tx: AppTx) =>
          closedScope.verifyStartInTransaction(
            tx,
            f.owner,
            {} as PreparedPilotConnection,
            randomUUID(),
          ),
        ),
      ).rejects.toThrow();
      await expect(
        h.db.transaction((tx: AppTx) =>
          closedScope.readAccountBindingInTransaction(
            tx,
            f.owner,
            randomUUID(),
          ),
        ),
      ).rejects.toThrow();
      for (const mismatch of ["transaction", "principal"]) {
        await expect(
          withWorkspaceMutationInDb(
            h.db,
            f.actor as Actor,
            f.workspaceId,
            "owner",
            (tx, current) =>
              factory.withOwnerInTransaction(tx, current, async (scope) => {
                await scope
                  .readAccountBindingInTransaction(
                    mismatch === "transaction" ? ({} as AppTx) : tx,
                    mismatch === "principal" ? { ...current } : current,
                    randomUUID(),
                  )
                  .catch(() => undefined);
              }),
          ),
        ).rejects.toThrow();
      }
      await expect(
        withWorkspaceMutationInDb(
          h.db,
          f.actor as Actor,
          f.workspaceId,
          "owner",
          (tx, current) =>
            factory.withOwnerInTransaction(tx, current, async (scope) => {
              const session =
                  await derivePilotPublishingSessionBinding(current),
                digest = await derivePilotPublishingCommandDigest(current, {
                  mode: "connect",
                  provider: "youtube",
                });
              const prepared = await scope.prepareStartInTransaction(
                tx,
                current,
                {
                  operationId: randomUUID(),
                  flowId: randomUUID(),
                  connectionId: randomUUID(),
                  mode: "connect",
                  provider: "youtube",
                  requestKey: randomUUID(),
                  requestDigest: digest.hash,
                  sessionBindingHash: session.hash,
                  sessionBindingKeyId: session.keyId,
                },
              );
              expect(prepared.state).toBe("prepared");
            }),
        ),
      ).rejects.toThrow("uncommitted");
      expect(await counts(f.workspaceId)).toEqual(before);
    });
    it("opening-backed disconnect binds the retained actual session key and exact account revision", async () => {
      const f = await h.ownerFixture(),
        accountId = randomUUID();
      await h.client`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status) VALUES(${accountId},${f.workspaceId},'youtube',${randomUUID()},'Opening account','connected')`;
      await h.client`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status) VALUES(${randomUUID()},${f.workspaceId},'youtube',${randomUUID()},'Unproved historical closure','disabled')`;
      expect(await recover(f)).toMatchObject({
        state: "unavailable",
        knownUsedLowerBound: "1",
      });
      const before = await counts(f.workspaceId);
      const keys = JSON.stringify({
        "native-retained": Buffer.alloc(32, 47).toString("base64"),
        "native-other": Buffer.alloc(32, 91).toString("base64"),
      });
      vi.stubEnv("PUBLISHING_KEYRING_KEYS", keys);

      try {
        await expect(
          disconnectOpeningAccount(f, accountId, "native-other"),
        ).rejects.toThrow("session");
        expect(await counts(f.workspaceId)).toEqual(before);
        expect(
          await disconnectOpeningAccount(f, accountId, "native-retained"),
        ).toMatchObject({
          state: "released",
          replayed: false,
        });
        const [result] =
          await h.client`SELECT id FROM publishing_pilot_connection_results WHERE workspace_id=${f.workspaceId}`;
        await expect(
          h.client`UPDATE publishing_pilot_connection_results SET session_key_id='native-other' WHERE id=${result.id}`,
        ).rejects.toThrow("append-only");
        expect(
          await h.db.transaction((tx: AppTx) =>
            factory.recoverOpeningInTransaction(tx, f.owner, {
              operationId: randomUUID(),
              expectedSnapshotSequence: "2",
              disclosureVersion: "current-publishing-connections-v1",
            }),
          ),
        ).toMatchObject({
          state: "unavailable",
          knownUsedLowerBound: "0",
          knownHeldLowerBound: "0",
        });
      } finally {
        vi.stubEnv(
          "PUBLISHING_KEYRING_KEYS",
          JSON.stringify({
            "native-retained": Buffer.alloc(32, 47).toString("base64"),
          }),
        );
      }
    });
    it("historical generation never authorizes fail, disconnect, attach or restore effects", async () => {
      const f = await h.ownerFixture(),
        accountId = randomUUID();
      await h.client`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status) VALUES(${accountId},${f.workspaceId},'youtube',${randomUUID()},'Historical negative source','connected')`;
      await recover(f);
      const old = await start(f, randomUUID(), {
        mode: "refresh",
        connectionId: accountId,
        expectedAccountRevision: "1",
      });
      if (old.state !== "started") throw new Error("expected original refresh");
      await disconnectOpeningAccount(f, accountId, "native-retained");
      const restored = await start(f, randomUUID(), {
        mode: "restore",
        connectionId: accountId,
        expectedAccountRevision: "2",
      });
      if (restored.state !== "started")
        throw new Error("expected current restore hold");
      expect(restored.binding.generation).toBe("2");
      const before = await ledgerHash(f.workspaceId),
        b = old.binding;
      for (const kind of ["fail", "disconnect", "attach", "restore"] as const) {
        let factoryRejected = false;
        await expect(
          withWorkspaceMutationInDb(
            h.db,
            f.actor as Actor,
            f.workspaceId,
            "owner",
            (tx, current) =>
              factory.withOwnerInTransaction(tx, current, async (scope) => {
                const repo = new PilotOAuthRepository(tx, f.workspaceId),
                  resultId = randomUUID(),
                  positive = kind === "attach" || kind === "restore",
                  disconnect = kind === "disconnect";
                const audit = await appendAuditReturningId(tx, {
                  workspaceId: current.workspaceId,
                  actorUserId: kind === "fail" ? null : current.actor.userId,
                  actorKind: kind === "fail" ? "system" : "user",
                  action: "publishing.connection.changed",
                  targetType: "account",
                  targetId: accountId,
                  metadata: {
                    state: positive
                      ? "connected"
                      : disconnect
                        ? "disabled"
                        : "reconnect_required",
                  },
                });
                const session =
                  await derivePilotPublishingSessionBinding(current);
                await repo.insertResult({
                  id: resultId,
                  workspace_id: f.workspaceId,
                  operation_id: disconnect ? randomUUID() : b.operationId,
                  connection_id: accountId,
                  flow_id: disconnect ? null : b.flowId,
                  grant_id: b.grantId,
                  allocation_id: b.allocationId,
                  generation: b.generation,
                  reservation_id: b.reservationId,
                  actor_id: current.actor.userId,
                  authority: kind === "fail" ? "terminal" : "owner",
                  session_hash: session.hash,
                  session_key_id: disconnect ? session.keyId : null,
                  kind,
                  reason:
                    kind === "attach"
                      ? "connected"
                      : kind === "restore"
                        ? "restored"
                        : disconnect
                          ? "local_disconnected"
                          : "known_cleanup",
                  source_flow_revision: disconnect ? null : "1",
                  flow_revision: disconnect ? null : "2",
                  source_flow_status: disconnect
                    ? null
                    : positive
                      ? "selecting"
                      : "pending",
                  exchange_fence: positive ? randomUUID() : null,
                  provider_outcome_hash: positive ? "a".repeat(64) : null,
                  previous_account_revision:
                    kind === "attach" || kind === "fail" ? null : "2",
                  account_revision: kind === "fail" ? "2" : "3",
                  provider_subject_hash: null,
                  credential_id: null,
                  candidate_credential_id: null,
                  previous_credential_id: null,
                  request_key: randomUUID(),
                  request_digest: b.requestDigest,
                  intent_hash: b.intentHash,
                  audit_id: audit,
                  effect_id: randomUUID(),
                });
                try {
                  const locator = {
                    workspaceId: f.workspaceId,
                    connectionId: accountId,
                    resultId,
                    expectedAllocationGeneration: "1",
                  };
                  if (kind === "fail") {
                    const capability = serviceCapabilityForCli(
                      "publishing.jobs.run",
                    );
                    await factory.withOriginalTerminalInTransaction(
                      tx,
                      capability,
                      b,
                      (terminal) =>
                        terminal.verifyCleanupInTransaction(
                          tx,
                          capability,
                          locator,
                        ),
                    );
                  } else
                    await scope.verifyResultInTransaction(tx, current, locator);
                } catch (error) {
                  factoryRejected = true;
                  throw error;
                }
              }),
          ),
        ).rejects.toThrow();
        expect(factoryRejected).toBe(true);
        expect(await ledgerHash(f.workspaceId)).toBe(before);
      }
    });
    for (const variant of [
      "valid",
      "owner",
      "missing_archive",
      "wrong_revision",
      "wrong_vault",
      "unrevoked_vault",
      "nullable_vault",
      "wrong_generation",
      "unknown_outcome",
      "wrong_audit_state",
    ] as const) {
      const auditStates: readonly ("disabled" | "connected")[] =
        variant === "valid"
          ? ["disabled"]
          : variant === "wrong_audit_state"
            ? ["connected"]
            : ["disabled", "connected"];
      for (const auditState of auditStates) {
        it(`disabled refresh terminal proof ${variant} with ${auditState} audit preserves exact released accounting`, async () => {
          const f = await h.ownerFixture(),
            accountId = randomUUID(),
            vaultId = variant === "nullable_vault" ? null : randomUUID();
          if (vaultId)
            await h.client`INSERT INTO publishing_credential_vault(id,workspace_id,provider,purpose,subject_ref,key_id,sealed_payload,expires_at) VALUES(${vaultId},${f.workspaceId},'youtube','publishing',${accountId},'native-retained',${Buffer.alloc(29)},clock_timestamp()+interval '1 hour')`;
          await h.client`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status,credential_id) VALUES(${accountId},${f.workspaceId},'youtube',${randomUUID()},'Controlled disabled proof','connected',${vaultId})`;
          await recover(f);
          const started = await start(f, randomUUID(), {
            mode: "refresh",
            connectionId: accountId,
            expectedAccountRevision: "1",
          });
          if (started.state !== "started")
            throw new Error("expected genuine original refresh");
          const b = started.binding;
          if (variant === "unknown_outcome")
            await withWorkspaceMutationInDb(
              h.db,
              f.actor as Actor,
              f.workspaceId,
              "owner",
              (tx, current) =>
                factory.withOwnerInTransaction(tx, current, async () => {
                  const repo = new PilotOAuthRepository(tx, f.workspaceId),
                    flow = await repo.flow(b.flowId);
                  if (!flow) throw new Error("missing original flow");
                  const claimed = await repo.claim(
                    flow,
                    randomUUID(),
                    new Date(Date.now() + 25000).toISOString(),
                  );
                  await repo.markUnknown(claimed);
                }),
            );
          if (variant === "missing_archive") {
            await withWorkspaceMutationInDb(
              h.db,
              f.actor as Actor,
              f.workspaceId,
              "owner",
              async (tx) => {
                const repo = new PilotOAuthRepository(tx, f.workspaceId),
                  account = await repo.account(accountId);
                if (!account?.credentialId)
                  throw new Error("missing controlled vault");
                await repo.revokeCredential(
                  account.provider,
                  account.id,
                  account.credentialId,
                );
                await repo.disableAccount(account);
              },
            );
          } else
            await disconnectOpeningAccount(f, accountId, "native-retained");
          if (variant === "wrong_revision")
            await h.client`UPDATE publishing_accounts SET revision=revision+1,display_name='Changed after disconnect' WHERE id=${accountId}`;
          if (variant === "unrevoked_vault")
            await h.client`UPDATE publishing_credential_vault SET revoked_at=NULL,revision=revision+1 WHERE id=${vaultId}`;
          if (variant === "wrong_generation") {
            const restore = await start(f, randomUUID(), {
              mode: "restore",
              connectionId: accountId,
              expectedAccountRevision: "2",
            });
            expect(restore.state).toBe("started");
          }
          const before = await ledgerHash(f.workspaceId);
          const [accountBefore] =
            await h.client`SELECT status,revision::text,credential_id FROM publishing_accounts WHERE id=${accountId}`;
          const [usageBefore] =
            await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${f.workspaceId} AND meter='publishing.connections'`;
          const generationsBefore =
            await h.client`SELECT g.generation::text,g.state,g.current_effect_id,g.row_version::text FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id WHERE a.workspace_id=${f.workspaceId} AND a.resource_id=${accountId} ORDER BY g.generation`;
          const capability = serviceCapabilityForCli("publishing.jobs.run");
          const write = async (tx: AppTx, current: typeof f.owner | null) => {
            const repo = new PilotOAuthRepository(tx, f.workspaceId),
              flow = await repo.flow(b.flowId),
              account = await repo.account(accountId);
            if (!flow || !account)
              throw new Error("missing original persisted facts");
            const audit = await appendAuditReturningId(tx, {
                workspaceId: f.owner.workspaceId,
                actorUserId: current?.actor.userId ?? null,
                actorKind: current ? "user" : "system",
                action: "publishing.connection.changed",
                targetType: "account",
                targetId: accountId,
                metadata: {
                  state: auditState,
                },
              }),
              resultId = randomUUID();
            let credential = account.credentialId;
            if (variant === "wrong_vault") {
              credential = randomUUID();
              await tx.execute(
                sql`INSERT INTO publishing_credential_vault(id,workspace_id,provider,purpose,subject_ref,key_id,sealed_payload,revoked_at) VALUES(${credential}::uuid,${f.workspaceId}::uuid,'youtube','publishing',${randomUUID()},'native-retained',${Buffer.alloc(29)},clock_timestamp())`,
              );
            }
            await repo.insertResult({
              id: resultId,
              workspace_id: f.workspaceId,
              operation_id: b.operationId,
              connection_id: accountId,
              flow_id: b.flowId,
              grant_id: b.grantId,
              allocation_id: b.allocationId,
              generation: b.generation,
              reservation_id: b.reservationId,
              actor_id: b.originalActorId,
              authority: current ? "owner" : "terminal",
              session_hash: flow.sessionHash,
              session_key_id: null,
              kind: "refresh_failed",
              reason: "known_cleanup",
              source_flow_revision: flow.revision,
              flow_revision: String(BigInt(flow.revision) + BigInt(1)),
              source_flow_status: flow.status,
              exchange_fence: flow.exchangeFence,
              provider_outcome_hash: flow.discoveryHash,
              previous_account_revision: account.revision,
              account_revision: account.revision,
              provider_subject_hash: null,
              credential_id: credential,
              candidate_credential_id: null,
              previous_credential_id: null,
              request_key: flow.requestKey,
              request_digest: b.requestDigest,
              intent_hash: b.intentHash,
              audit_id: audit,
              effect_id: null,
            });
            await repo.completeFlow(
              flow,
              resultId,
              "abandoned",
              flow.discoveryHash,
            );
            return {
              workspaceId: f.workspaceId,
              connectionId: accountId,
              resultId,
              expectedAllocationGeneration: b.generation,
            };
          };
          const result =
            variant === "owner"
              ? withWorkspaceMutationInDb(
                  h.db,
                  f.actor as Actor,
                  f.workspaceId,
                  "owner",
                  (tx, current) =>
                    factory.withOwnerInTransaction(tx, current, async (scope) =>
                      scope.applyResultInTransaction(
                        tx,
                        current,
                        await scope.verifyResultInTransaction(
                          tx,
                          current,
                          await write(tx, current),
                        ),
                      ),
                    ),
                )
              : h.db.transaction((tx: AppTx) =>
                  factory.withOriginalTerminalInTransaction(
                    tx,
                    capability,
                    b,
                    async (scope) =>
                      scope.applyCleanupInTransaction(
                        tx,
                        capability,
                        await scope.verifyCleanupInTransaction(
                          tx,
                          capability,
                          await write(tx, null),
                        ),
                      ),
                  ),
                );
          if (variant === "valid") {
            expect(await result).toMatchObject({
              state: "released",
              replayed: false,
            });
            const [closed] =
              await h.client`SELECT r.kind,r.authority,a.metadata FROM publishing_connections_oauth f JOIN publishing_pilot_connection_results r ON r.id=f.pilot_terminal_result_id JOIN identity_audit_events a ON a.id=r.audit_id WHERE f.id=${b.flowId}`;
            expect(closed).toEqual({
              kind: "refresh_failed",
              authority: "terminal",
              metadata: { state: "disabled" },
            });
          } else {
            await expect(result).rejects.toThrow();
            expect(await ledgerHash(f.workspaceId)).toBe(before);
            const [flow] =
              await h.client`SELECT pilot_terminal_result_id FROM publishing_connections_oauth WHERE id=${b.flowId}`;
            expect(flow.pilot_terminal_result_id).toBeNull();
          }
          const [accountAfter] =
            await h.client`SELECT status,revision::text,credential_id FROM publishing_accounts WHERE id=${accountId}`;
          expect(accountAfter).toEqual(accountBefore);
          const [usageAfter] =
            await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${f.workspaceId} AND meter='publishing.connections'`;
          expect(usageAfter).toEqual(usageBefore);
          expect(
            await h.client`SELECT g.generation::text,g.state,g.current_effect_id,g.row_version::text FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id WHERE a.workspace_id=${f.workspaceId} AND a.resource_id=${accountId} ORDER BY g.generation`,
          ).toEqual(generationsBefore);
        });
      }
    }
    it("current owner, session, disclosure and snapshot CAS are required before effects", async () => {
      const f = await h.ownerFixture(),
        outsider = await h.ownerFixture(),
        before = await counts(f.workspaceId);
      await expect(
        h.db.transaction((tx: AppTx) =>
          factory.readOpeningInTransaction(tx, {
            ...f.owner,
            actor: outsider.actor as Actor,
          }),
        ),
      ).rejects.toThrow();
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${outsider.actor.userId})`;
      await expect(
        h.db.transaction((tx: AppTx) =>
          factory.recoverOpeningInTransaction(
            tx,
            { ...f.owner, actor: outsider.actor as Actor },
            {
              operationId: randomUUID(),
              expectedSnapshotSequence: "1",
              disclosureVersion: "current-publishing-connections-v1",
            },
          ),
        ),
      ).rejects.toThrow();
      await expect(
        h.db.transaction((tx: AppTx) =>
          factory.recoverOpeningInTransaction(tx, f.owner, {
            operationId: randomUUID(),
            expectedSnapshotSequence: "2",
            disclosureVersion: "current-publishing-connections-v1",
          }),
        ),
      ).rejects.toThrow();
      expect(await counts(f.workspaceId)).toEqual(before);
      const operationId = randomUUID(),
        command = {
          operationId,
          expectedSnapshotSequence: "1",
          disclosureVersion: "current-publishing-connections-v1" as const,
        };
      const result = await h.db.transaction((tx: AppTx) =>
        factory.recoverOpeningInTransaction(tx, f.owner, command),
      );
      const after = await counts(f.workspaceId);
      expect(
        await h.db.transaction((tx: AppTx) =>
          factory.recoverOpeningInTransaction(tx, f.owner, command),
        ),
      ).toEqual(result);
      expect(await counts(f.workspaceId)).toEqual(after);
      await expect(
        h.db.transaction((tx: AppTx) =>
          factory.recoverOpeningInTransaction(
            tx,
            {
              ...f.owner,
              actor: { ...f.owner.actor, sessionId: "other-session" } as Actor,
            },
            command,
          ),
        ),
      ).rejects.toThrow();
      await expect(
        h.db.transaction((tx: AppTx) =>
          factory.recoverOpeningInTransaction(tx, f.owner, {
            ...command,
            operationId: randomUUID(),
          }),
        ),
      ).rejects.toThrow();
      expect(await counts(f.workspaceId)).toEqual(after);
    });
    it("expired and unknown legacy exchanges retain held capacity during explicit recovery", async () => {
      const f = await h.ownerFixture(),
        accountId = randomUUID(),
        pendingId = randomUUID(),
        unknownId = randomUUID();
      await h.client`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status) VALUES(${accountId},${f.workspaceId},'youtube',${randomUUID()},'Current account','connected')`;
      await h.client`INSERT INTO publishing_connections_oauth(id,workspace_id,actor_user_id,provider,state_hash,status,reservation_key,expires_at) VALUES(${pendingId},${f.workspaceId},${f.actor.userId},'youtube',${randomUUID()},'pending',${randomUUID()},clock_timestamp()-interval '1 day'),(${unknownId},${f.workspaceId},${f.actor.userId},'youtube',${randomUUID()},'exchange_unknown',${randomUUID()},clock_timestamp()-interval '1 day')`;
      expect(await recover(f)).toMatchObject({
        state: "verified",
        used: "1",
        held: "2",
      });
      const [flows] =
        await h.client`SELECT count(*)::int AS retained FROM publishing_connections_oauth WHERE workspace_id=${f.workspaceId} AND status IN ('pending','exchange_unknown')`;
      expect(flows.retained).toBe(2);
      const [allocated] =
        await h.client`SELECT count(*)::int AS n FROM billing_pilot_resource_allocations WHERE workspace_id=${f.workspaceId} AND meter='publishing.connections'`;
      expect(allocated.n).toBe(3);
    });
    it("ambiguous disabled inventory remains unavailable with confirmed held lower bound", async () => {
      const f = await h.ownerFixture();
      await h.client`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status) VALUES(${randomUUID()},${f.workspaceId},'youtube',${randomUUID()},'Unproved closure','disabled')`;
      await h.client`INSERT INTO publishing_connections_oauth(id,workspace_id,actor_user_id,provider,state_hash,status,reservation_key,expires_at) VALUES(${randomUUID()},${f.workspaceId},${f.actor.userId},'youtube',${randomUUID()},'exchange_unknown',${randomUUID()},clock_timestamp()-interval '1 day')`;
      expect(await recover(f)).toMatchObject({
        state: "unavailable",
        used: null,
        held: null,
        knownUsedLowerBound: "0",
        knownHeldLowerBound: "1",
        reason: "reconciliation_required",
      });
      const before = await counts(f.workspaceId);
      expect(await start(f)).toMatchObject({
        state: "blocked",
        reason: "unavailable_baseline",
      });
      expect(await counts(f.workspaceId)).toEqual(before);
    });
    it("keyset pages include the 201st source and reject scans beyond ten thousand", async () => {
      const f = await h.ownerFixture();
      await h.client`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status) SELECT gen_random_uuid(),${f.workspaceId},'youtube',gen_random_uuid()::text,'Bounded source','connected' FROM generate_series(1,201)`;
      expect(await recover(f)).toMatchObject({
        state: "verified",
        used: "201",
        held: "0",
      });
      const [entries] =
        await h.client`SELECT count(*)::int AS n FROM billing_pilot_opening_entries WHERE workspace_id=${f.workspaceId} AND meter='publishing.connections'`;
      expect(entries.n).toBe(201);
      const over = await h.ownerFixture();
      await h.client`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status) SELECT gen_random_uuid(),${over.workspaceId},'youtube',gen_random_uuid()::text,'Bounded source','connected' FROM generate_series(1,10001)`;
      const before = await counts(over.workspaceId);
      await expect(recover(over)).rejects.toThrow("scan bounds");
      expect(await counts(over.workspaceId)).toEqual(before);
      const [usage] =
        await h.client`SELECT totals_state,used,held,opening_meter_sequence::text FROM billing_pilot_usage WHERE workspace_id=${over.workspaceId} AND meter='publishing.connections'`;
      expect(usage).toEqual({
        totals_state: "unavailable",
        used: null,
        held: null,
        opening_meter_sequence: "1",
      });
    });
    it("genuine original terminal cleanup releases an unsent hold after grant revocation", async () => {
      const f = await h.ownerFixture();
      await recover(f);
      const started = await start(f);
      if (started.state !== "started") throw new Error("expected start");
      const b: PilotConnectionBinding = started.binding;
      await h.client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=clock_timestamp() WHERE id=${b.grantId}`;
      const capability = serviceCapabilityForCli("publishing.jobs.run");
      await h.db.transaction((tx: AppTx) =>
        factory.withOriginalTerminalInTransaction(
          tx,
          capability,
          b,
          async (scope) => {
            const repo = new PilotOAuthRepository(tx, f.workspaceId),
              flow = await repo.flow(b.flowId);
            if (!flow) throw new Error("flow missing");
            const resultId = randomUUID(),
              effectId = randomUUID();
            const audit = await appendAuditReturningId(tx, {
              workspaceId: f.owner.workspaceId,
              actorUserId: null,
              actorKind: "system",
              action: "publishing.connection.changed",
              targetType: "account",
              targetId: b.connectionId,
              metadata: { state: "reconnect_required" },
            });
            await repo.insertResult({
              id: resultId,
              workspace_id: b.workspaceId,
              operation_id: b.operationId,
              connection_id: b.connectionId,
              flow_id: b.flowId,
              grant_id: b.grantId,
              allocation_id: b.allocationId,
              generation: b.generation,
              reservation_id: b.reservationId,
              actor_id: b.originalActorId,
              authority: "terminal",
              session_hash: flow.sessionHash,
              session_key_id: null,
              kind: "fail",
              reason: "known_cleanup",
              source_flow_revision: flow.revision,
              flow_revision: String(BigInt(flow.revision) + BigInt(1)),
              source_flow_status: "pending",
              exchange_fence: null,
              provider_outcome_hash: null,
              previous_account_revision: null,
              account_revision: null,
              provider_subject_hash: null,
              credential_id: null,
              candidate_credential_id: null,
              previous_credential_id: null,
              request_key: flow.requestKey,
              request_digest: b.requestDigest,
              intent_hash: b.intentHash,
              audit_id: audit,
              effect_id: effectId,
            });
            await repo.completeFlow(flow, resultId, "abandoned", null);
            const proof = await scope.verifyCleanupInTransaction(
              tx,
              capability,
              {
                workspaceId: b.workspaceId,
                connectionId: b.connectionId,
                resultId,
                expectedAllocationGeneration: b.generation,
              },
            );
            expect(
              await scope.applyCleanupInTransaction(tx, capability, proof),
            ).toMatchObject({ state: "released", replayed: false });
          },
        ),
      );
      const [usage] =
        await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${f.workspaceId} AND meter='publishing.connections'`;
      expect(usage).toEqual({ used: "0", held: "0" });
      const [line] =
        await h.client`SELECT committed::text,held::text,released::text,producer_version::text FROM billing_pilot_reservation_lines WHERE reservation_id=${b.reservationId}`;
      expect(line).toEqual({
        committed: "0",
        held: "0",
        released: "1",
        producer_version: "1",
      });
    });
    it("forged service and original locators cannot enter terminal accounting", async () => {
      const f = await h.ownerFixture();
      await recover(f);
      const started = await start(f);
      if (started.state !== "started")
        throw new Error("expected genuine start");
      const before = await counts(f.workspaceId);
      for (const capability of [
        { purpose: "publishing.jobs.run" } as ServiceCapability,
        serviceCapabilityForCli("intelligence.jobs.run"),
      ])
        await expect(
          h.db.transaction((tx: AppTx) =>
            factory.withOriginalTerminalInTransaction(
              tx,
              capability,
              started.binding,
              async () => {
                throw new Error("forged authority entered");
              },
            ),
          ),
        ).rejects.toThrow();
      await expect(
        h.db.transaction((tx: AppTx) =>
          factory.withOriginalTerminalInTransaction(
            tx,
            serviceCapabilityForCli("publishing.jobs.run"),
            { ...started.binding, generation: "2" },
            async () => {
              throw new Error("forged locator entered");
            },
          ),
        ),
      ).rejects.toThrow();
      expect(await counts(f.workspaceId)).toEqual(before);
    });
    it("deferred recovery completeness rejects producer changes after the full scan", async () => {
      const f = await h.ownerFixture(),
        before = await counts(f.workspaceId);
      await expect(
        withWorkspaceMutationInDb(
          h.db,
          f.actor as Actor,
          f.workspaceId,
          "owner",
          async (tx, current) => {
            await factory.recoverOpeningInTransaction(tx, current, {
              operationId: randomUUID(),
              expectedSnapshotSequence: "1",
              disclosureVersion: "current-publishing-connections-v1",
            });
            await tx.execute(
              sql`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status) VALUES(${randomUUID()}::uuid,${f.workspaceId}::uuid,'youtube',${randomUUID()},'Changed after scan','connected')`,
            );
          },
        ),
      ).rejects.toThrow("exhaust");
      expect(await counts(f.workspaceId)).toEqual(before);
      const [usage] =
        await h.client`SELECT totals_state,used,held,opening_meter_sequence::text FROM billing_pilot_usage WHERE workspace_id=${f.workspaceId} AND meter='publishing.connections'`;
      expect(usage).toEqual({
        totals_state: "unavailable",
        used: null,
        held: null,
        opening_meter_sequence: "1",
      });
    });
    for (const variant of [
      "future_capture",
      "wrong_birth_transaction",
    ] as const) {
      it(`recovery provenance ${variant} retains canonical capture and birth bounds`, async () => {
        const f = await h.ownerFixture(),
          before = await ledgerHash(f.workspaceId);
        let intercepted = 0,
          birthTransaction: string | null = null;
        const recovery = withWorkspaceMutationInDb(
          h.db,
          f.actor as Actor,
          f.workspaceId,
          "owner",
          async (tx, current) => {
            const [birth] = await tx.execute(
              sql`SELECT txid_current()::text AS id`,
            );
            birthTransaction = String(birth.id);
            const wrapped = new Proxy(tx, {
              get(target, key, receiver) {
                if (key !== "execute")
                  return Reflect.get(target, key, receiver);
                return (query: Parameters<typeof tx.execute>[0]) => {
                  const compiled = new PgDialect().sqlToQuery(
                    query as ReturnType<typeof sql>,
                  );
                  if (
                    !compiled.sql.includes(
                      "INSERT INTO billing_pilot_opening_headers",
                    )
                  )
                    return target.execute(query);
                  intercepted++;
                  const altered =
                    variant === "future_capture"
                      ? compiled.sql.replace(
                          "clock_timestamp(),",
                          "clock_timestamp()+interval '1 day',",
                        )
                      : compiled.sql
                          .replace(
                            "captured_at,issuer_actor_id",
                            "captured_at,creation_transaction_id,issuer_actor_id",
                          )
                          .replace(
                            "clock_timestamp(),",
                            "clock_timestamp(),1,",
                          );
                  if (altered === compiled.sql)
                    throw new Error(
                      "native mutation did not bind actual recovery header",
                    );
                  const chunks = altered
                    .split(/(\$\d+)/u)
                    .map((chunk) =>
                      /^\$\d+$/u.test(chunk)
                        ? sql`${compiled.params[Number(chunk.slice(1)) - 1]}`
                        : sql.raw(chunk),
                    );
                  return target.execute(sql.join(chunks, sql.raw("")));
                };
              },
            });
            return factory.recoverOpeningInTransaction(wrapped, current, {
              operationId: randomUUID(),
              expectedSnapshotSequence: "1",
              disclosureVersion: "current-publishing-connections-v1",
            });
          },
        );
        if (variant === "future_capture") {
          await expect(recovery).rejects.toThrow("capture");
          expect(await ledgerHash(f.workspaceId)).toBe(before);
        } else {
          expect(await recovery).toMatchObject({
            state: "verified",
            used: "0",
            held: "0",
          });
          const [row] =
            await h.client`SELECT creation_transaction_id::text FROM billing_pilot_opening_headers WHERE workspace_id=${f.workspaceId} AND sequence=2`;
          expect(row.creation_transaction_id).toBe(birthTransaction);
          expect(row.creation_transaction_id).not.toBe("1");
        }
        expect(intercepted).toBe(1);
      });
    }
  },
);
