import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import type { PilotResearchReservationInput } from "../application/pilot-ports";
import {
  applyVerifiedPilotSettlementLine,
  reservePilotActionInTransaction,
} from "./pilot-repository";
import { createPilotResearchRuntime } from "./pilot-runtime";
import { billingPilotUsage } from "./pilot-schema";

const databaseUrl = process.env.PILOT_RESEARCH_TEST_DATABASE_URL;
if (process.env.PILOT_RESEARCH_NATIVE_REQUIRED === "true" && !databaseUrl)
  throw new Error("PILOT_RESEARCH_TEST_DATABASE_URL_required");
const native = databaseUrl ? describe : describe.skip;

native("native Billing research scopes with canonical producer family", () => {
  let h: ResearchFixture;
  let client: ResearchFixture["client"];
  let db: ResearchFixture["db"];
  let runtime: ResearchFixture["runtime"];
  let verifier: ResearchFixture["verifier"];
  beforeAll(async () => {
    if (!databaseUrl)
      throw new Error("PILOT_RESEARCH_TEST_DATABASE_URL_required");
    h = await openResearchFixture(databaseUrl);
    ({ client, db, runtime, verifier } = h);
  }, 120000);
  afterAll(async () => {
    if (h) await h.close();
  });
  const fixture = () => h.ownerFixture();
  const input = () => h.newCommand();
  const reserve = (f: Awaited<ReturnType<typeof fixture>>, command = input()) =>
    h.reserve(f, command);
  function generic(command: PilotResearchReservationInput, units = "1") {
    return {
      operationId: command.operationId,
      jobOrResourceId: command.jobId,
      idempotencyKey: command.idempotencyKey,
      canonicalIntent: command.canonicalIntent,
      producer: "intelligence" as const,
      lines: [{ meter: "intelligence.research" as const, units }],
    };
  }
  async function image(workspaceId: string) {
    const [state] = await client`
      SELECT u.used::text,u.held::text,u.version::text,
        (SELECT count(*)::int FROM billing_pilot_reservations WHERE workspace_id=${workspaceId}) AS reservations,
        (SELECT count(*)::int FROM billing_pilot_reservation_lines WHERE workspace_id=${workspaceId}) AS lines,
        (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${workspaceId}) AS audits,
        (SELECT count(*)::int FROM intelligence_research_aggregates WHERE workspace_id=${workspaceId}) AS facts
      FROM billing_pilot_usage u WHERE workspace_id=${workspaceId} AND meter='intelligence.research'`;
    return state;
  }

  it("creates through generic reserve, replays at full quota and rejects changed immutable identity", async () => {
    const f = await fixture();
    const command = input();
    const receipt = await db.transaction(async (tx) => {
      const receipt = await reservePilotActionInTransaction(
        tx,
        f.owner,
        generic(command),
      );
      const [reservation] = await tx.execute(
        sql`SELECT grant_id,policy_hash,intent_hash FROM billing_pilot_reservations WHERE id=${receipt.reservationId}::uuid`,
      );
      await h.persistPrepared(tx, f, command, {
        reservationId: receipt.reservationId,
        grantId: String(reservation.grant_id),
        policyHash: String(reservation.policy_hash),
        intentHash: String(reservation.intent_hash),
      });
      return receipt;
    });
    const original = { command, receipt };
    for (let index = 1; index < 20; index++) await reserve(f);
    const before = await image(f.workspaceId);
    expect(before).toMatchObject({
      used: "0",
      held: "20",
      reservations: 20,
      lines: 20,
    });
    expect(
      await db.transaction((tx) =>
        reservePilotActionInTransaction(tx, f.owner, generic(original.command)),
      ),
    ).toEqual(original.receipt);
    await expect(
      db.transaction((tx) =>
        reservePilotActionInTransaction(
          tx,
          f.owner,
          generic({ ...original.command, jobId: randomUUID() }),
        ),
      ),
    ).rejects.toThrow();
    expect(await image(f.workspaceId)).toEqual(before);
  });
  it("replays the original scoped reservation at full quota and rejects a foreign AppTx token", async () => {
    const f = await fixture();
    const original = await reserve(f);
    for (let index = 1; index < 20; index++) await reserve(f);
    const before = await image(f.workspaceId);
    expect((await reserve(f, original.command)).receipt).toEqual(
      original.receipt,
    );
    expect(await image(f.workspaceId)).toEqual(before);
    const other = await fixture();
    await db.transaction((tx) =>
      runtime.withAdmissionInTransaction(tx, other.owner, async (scope) => {
        const command = input();
        const result = await scope.prepareInTransaction(
          tx,
          other.owner,
          command,
        );
        if (result.kind !== "prepared") throw new Error("Expected preparation");
        await db.transaction(async (foreignTx) => {
          await expect(
            scope.commitInTransaction(foreignTx, other.owner, result.prepared),
          ).rejects.toThrow(/scope_invalid/);
        });
        await h.persistPrepared(tx, other, command, result.prepared);
        await scope.commitInTransaction(tx, other.owner, result.prepared);
      }),
    );
  });

  it.each(["before-commit", "after-commit"])(
    "rolls back callback failure %s including real audit and hold writes",
    async (stage) => {
      const f = await fixture();
      const before = await image(f.workspaceId);
      await expect(
        db.transaction((tx) =>
          runtime.withAdmissionInTransaction(tx, f.owner, async (scope) => {
            const command = input();
            const result = await scope.prepareInTransaction(
              tx,
              f.owner,
              command,
            );
            if (result.kind !== "prepared")
              throw new Error("Expected preparation");
            await h.persistPrepared(tx, f, command, result.prepared);
            if (stage === "after-commit")
              await scope.commitInTransaction(tx, f.owner, result.prepared);
            throw new Error("controlled_callback_failure");
          }),
        ),
      ).rejects.toThrow("controlled_callback_failure");
      expect(await image(f.workspaceId)).toEqual(before);
    },
  );

  it.each(["usage", "owner", "revoke"])(
    "rejects and rolls back same-AppTx %s change after preparation",
    async (change) => {
      const f = await fixture();
      const before = await image(f.workspaceId);
      const replacement = randomUUID();
      if (change === "owner") {
        await client`INSERT INTO users(id,clerk_user_id) VALUES(${replacement},${`replacement-${replacement}`})`;
        await client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${replacement})`;
      }
      await expect(
        db.transaction((tx) =>
          runtime.withAdmissionInTransaction(tx, f.owner, async (scope) => {
            const command = input();
            const result = await scope.prepareInTransaction(
              tx,
              f.owner,
              command,
            );
            if (result.kind !== "prepared")
              throw new Error("Expected preparation");
            await h.persistPrepared(tx, f, command, result.prepared);
            // Deliberately inconsistent interim CAS state is rolled back below;
            // the assertion is inside the callback, before deferred SQL guards.
            if (change === "usage")
              await tx.execute(
                sql`UPDATE billing_pilot_usage SET held=20,known_held_lower_bound=20,version=version+1 WHERE workspace_id=${f.workspaceId}::uuid AND meter='intelligence.research'`,
              );
            if (change === "owner")
              await tx.execute(
                sql`UPDATE identity_workspaces SET owner_user_id=${replacement}::uuid WHERE id=${f.workspaceId}::uuid`,
              );
            if (change === "revoke")
              await tx.execute(
                sql`UPDATE billing_pilot_grants SET state='revoked',revoked_at=now() WHERE workspace_id=${f.workspaceId}::uuid`,
              );
            const expected =
              change === "usage"
                ? {
                    code: "admission_denied",
                    message: "Pilot accounting rejected: admission_denied",
                  }
                : {
                    code: "CONFLICT",
                    message:
                      change === "owner"
                        ? "Research owner authority changed after preparation."
                        : "Research grant changed after preparation.",
                  };
            await expect(
              scope.commitInTransaction(tx, f.owner, result.prepared),
            ).rejects.toMatchObject(expected);
            throw new Error("expected_same_transaction_recheck_rollback");
          }),
        ),
      ).rejects.toThrow("expected_same_transaction_recheck_rollback");
      expect(await image(f.workspaceId)).toEqual(before);
      const [authority] =
        await client`SELECT w.owner_user_id,g.state FROM identity_workspaces w JOIN billing_pilot_grants g ON g.workspace_id=w.id WHERE w.id=${f.workspaceId}`;
      expect(authority).toEqual({
        owner_user_id: f.actor.userId,
        state: "active",
      });
    },
  );

  it.each(["capture", "release"])(
    "settles an original revoked hold via actual DB bigint conversion (%s)",
    async (outcome) => {
      const f = await fixture();
      const original = await reserve(f);
      const dispatch =
        outcome === "capture" ? await h.authorize(original, f) : null;
      await client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=now() WHERE workspace_id=${f.workspaceId}`;
      const evidence = {
        reservationId: original.receipt.reservationId,
        producerOperationId: original.command.operationId,
        evidenceRevision: randomUUID(),
      };
      const capability = serviceCapabilityForCli("intelligence.jobs.run");
      await db.transaction((tx) =>
        runtime.withTerminalInTransaction(
          tx,
          capability,
          evidence,
          async (scope) => {
            await h.persistTerminal(
              tx,
              f,
              original,
              outcome === "capture",
              dispatch,
              evidence.evidenceRevision,
            );
            const proof = await verifier.verifyPersistedEvidenceInTransaction(
              tx,
              capability,
              evidence,
            );
            const [usage] = await tx
              .select({
                limit: billingPilotUsage.meterLimit,
                used: billingPilotUsage.used,
                held: billingPilotUsage.held,
              })
              .from(billingPilotUsage)
              .where(eq(billingPilotUsage.workspaceId, f.workspaceId))
              .then((values) =>
                values.filter((row) => row.limit === BigInt(20)),
              );
            const line = proof.lines[0];
            if (!usage || !line) throw new Error("Missing native usage/proof");
            expect(typeof usage.limit).toBe("bigint");
            expect(typeof usage.held).toBe("bigint");
            // Exact historical call shape, using genuine Drizzle bigint rows: no reviewed source mutation.
            expect(() =>
              applyVerifiedPilotSettlementLine(
                null,
                line,
                usage,
                "lifetime",
                "revoked",
              ),
            ).toThrow(/invalid_units/);
            expect(
              await scope.settleInTransaction(tx, capability, evidence),
            ).toEqual({
              state: outcome === "capture" ? "captured" : "released",
            });
          },
        ),
      );
      const beforeReplay = await image(f.workspaceId);
      expect(beforeReplay).toMatchObject({
        used: outcome === "capture" ? "1" : "0",
        held: "0",
        facts: 1,
        reservations: 1,
        lines: 1,
      });
      await db.transaction((tx) =>
        runtime.withTerminalInTransaction(tx, capability, evidence, (scope) =>
          scope.settleInTransaction(tx, capability, evidence),
        ),
      );
      expect(await image(f.workspaceId)).toEqual(beforeReplay);
    },
  );

  it("rejects missing verifier before any callback or accounting effects", async () => {
    const f = await fixture();
    const before = await image(f.workspaceId);
    const run = vi.fn();
    await expect(
      db.transaction((tx) =>
        createPilotResearchRuntime().withAdmissionInTransaction(
          tx,
          f.owner,
          run,
        ),
      ),
    ).rejects.toMatchObject({ code: "PILOT_VERIFIER_UNBOUND" });
    expect(run).not.toHaveBeenCalled();
    expect(await image(f.workspaceId)).toEqual(before);
  });

  it.each(["workspace", "grant", "usage"])(
    "observes the actual %s prefix lock before producer callback work",
    async (row) => {
      const f = await fixture();
      let release!: () => void;
      let announce!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const entered = new Promise<void>((resolve) => {
        announce = resolve;
      });
      let firstPid = 0;
      let secondPid = 0;
      const pending: Promise<unknown>[] = [];
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const first = db.transaction((tx) =>
          runtime.withAdmissionInTransaction(tx, f.owner, async (scope) => {
            firstPid = Number(
              (await tx.execute(sql`SELECT pg_backend_pid() AS pid`))[0]?.pid,
            );
            announce();
            await gate;
            const command = input();
            const result = await scope.prepareInTransaction(
              tx,
              f.owner,
              command,
            );
            if (result.kind !== "prepared")
              throw new Error("Expected preparation");
            await h.persistPrepared(tx, f, command, result.prepared);
            await scope.commitInTransaction(tx, f.owner, result.prepared);
          }),
        );
        pending.push(first);
        await Promise.race([
          entered,
          new Promise<never>((_resolve, reject) => {
            timeout = setTimeout(
              () => reject(new Error("native_prefix_enter_timeout")),
              5000,
            );
          }),
        ]);
        const second = db.transaction(async (tx) => {
          secondPid = Number(
            (await tx.execute(sql`SELECT pg_backend_pid() AS pid`))[0]?.pid,
          );
          if (row === "workspace")
            await tx.execute(
              sql`SELECT id FROM identity_workspaces WHERE id=${f.workspaceId}::uuid FOR UPDATE`,
            );
          if (row === "grant")
            await tx.execute(
              sql`SELECT id FROM billing_pilot_grants WHERE workspace_id=${f.workspaceId}::uuid FOR UPDATE`,
            );
          if (row === "usage")
            await tx.execute(
              sql`SELECT grant_id FROM billing_pilot_usage WHERE workspace_id=${f.workspaceId}::uuid AND meter='intelligence.research' FOR UPDATE`,
            );
        });
        pending.push(second);
        const deadline = Date.now() + 5000;
        let observed = false;
        while (Date.now() < deadline) {
          if (secondPid) {
            const [blocked] =
              await client`SELECT pg_blocking_pids(${secondPid}) AS blockers`;
            if (((blocked?.blockers ?? []) as number[]).includes(firstPid)) {
              observed = true;
              break;
            }
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(firstPid).toBeGreaterThan(0);
        expect(secondPid).not.toBe(firstPid);
        expect(observed).toBe(true);
        release();
        await Promise.all([first, second]);
        expect(await image(f.workspaceId)).toMatchObject({
          used: "0",
          held: "1",
          reservations: 1,
        });
      } finally {
        if (timeout) clearTimeout(timeout);
        release();
        await Promise.allSettled(pending);
      }
    },
  );
});
