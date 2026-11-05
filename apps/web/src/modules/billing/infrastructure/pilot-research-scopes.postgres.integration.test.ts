import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import {
  assertServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { createCreativePilotStorageOpeningCollector } from "@/modules/creative/infrastructure/media/pilot-storage-opening";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  recordPilotOwnerEnrollmentIntentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
import type {
  PilotProducerEvidenceVerifier,
  PilotResearchReservationInput,
  PilotVerifiedSettlementLine,
} from "../application/pilot-ports";
import {
  beginPilotEnrollmentInTransaction,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "../application/pilot-service";
import {
  applyVerifiedPilotSettlementLine,
  grantPilotWorkspaceInTransaction,
  installPilotPolicyInTransaction,
  reservePilotActionInTransaction,
} from "./pilot-repository";
import { createPilotResearchRuntime } from "./pilot-runtime";
import { billingPilotUsage } from "./pilot-schema";

const databaseUrl = process.env.PILOT_RESEARCH_TEST_DATABASE_URL;
const native = databaseUrl ? describe : describe.skip;

native(
  "native Billing research accounting boundary (controlled fixture verifier)",
  () => {
    const namespace = `pilot_research_${randomUUID().replaceAll("-", "")}`;
    let bootstrap: ReturnType<typeof postgres>;
    let client: ReturnType<typeof postgres>;
    let db: AppDb;
    let created = false;

    beforeAll(async () => {
      if (!databaseUrl)
        throw new Error("PILOT_RESEARCH_TEST_DATABASE_URL_required");
      const target = new URL(databaseUrl);
      if (
        target.hostname !== "127.0.0.1" ||
        target.port !== "55484" ||
        target.pathname !== "/test_identitycanonical_20261105" ||
        target.username !== "backend_test" ||
        target.search ||
        target.password
      )
        throw new Error("refusing_unapproved_research_fixture");
      bootstrap = postgres(databaseUrl, {
        max: 1,
        prepare: false,
        onnotice: () => {},
      });
      const [identity] =
        await bootstrap`SELECT current_setting('data_directory') AS directory,current_setting('server_version_num') AS version,current_database() AS db,current_user AS role,host(inet_server_addr()) AS address,inet_server_port() AS port,(SELECT oid::int FROM pg_database WHERE datname=current_database()) AS oid`;
      expect(identity).toEqual({
        directory: "/tmp/fastlane-backend-native-20261104/data",
        version: "170011",
        db: "test_identitycanonical_20261105",
        role: "backend_test",
        address: "127.0.0.1",
        port: 55484,
        oid: 126576,
      });
      const [extensions] =
        await bootstrap`SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname='vector') AS vector,EXISTS(SELECT 1 FROM pg_extension WHERE extname='pgcrypto') AS pgcrypto`;
      expect(extensions).toEqual({ vector: true, pgcrypto: true });
      await bootstrap.unsafe(`CREATE SCHEMA "${namespace}"`);
      created = true;
      client = postgres(databaseUrl, {
        max: 5,
        prepare: false,
        onnotice: () => {},
        connection: {
          search_path: `"${namespace}",public`,
          statement_timeout: 15000,
          lock_timeout: 10000,
        },
      });
      const directory = fileURLToPath(
        new URL("../../../../drizzle/", import.meta.url),
      );
      const journal = JSON.parse(
        await readFile(`${directory}meta/_journal.json`, "utf8"),
      ) as { entries: { tag: string }[] };
      expect(journal.entries).toHaveLength(17);
      expect(journal.entries.at(-1)?.tag).toBe(
        "0022_pilot_competitor_recovery",
      );
      for (const entry of journal.entries) {
        const ddl = (await readFile(`${directory}${entry.tag}.sql`, "utf8"))
          .replace(
            /^CREATE EXTENSION IF NOT EXISTS (?:vector|pgcrypto);\s*/gimu,
            "",
          )
          .replaceAll("public.", `"${namespace}".`)
          .replaceAll('"public".', `"${namespace}".`);
        await client.unsafe(ddl);
      }
      // Fixture-only accounting evidence; deliberately not an Intelligence producer schema/proof.
      await client`CREATE TABLE controlled_research_facts (id uuid PRIMARY KEY,workspace_id uuid NOT NULL,reservation_id uuid NOT NULL,operation_id uuid NOT NULL,revision text NOT NULL,outcome text NOT NULL CHECK(outcome IN ('capture','release')),UNIQUE(reservation_id,revision))`;
      db = drizzle(client, { schema });
      vi.stubEnv(
        "INTERNAL_JOB_TOKEN",
        "owned-native-research-token".padEnd(64, "x"),
      );
      vi.stubEnv("INTERNAL_JOB_SCOPES", "intelligence.jobs.run");
      await db.transaction((tx) => installPilotPolicyInTransaction(tx));
    }, 120000);

    afterAll(async () => {
      try {
        if (client) await client.end({ timeout: 5 });
      } finally {
        try {
          if (bootstrap && created) {
            await bootstrap.unsafe(`DROP SCHEMA "${namespace}" CASCADE`);
            expect(
              await bootstrap`SELECT nspname FROM pg_namespace WHERE nspname=${namespace}`,
            ).toHaveLength(0);
          }
        } finally {
          if (bootstrap) await bootstrap.end({ timeout: 5 });
          vi.unstubAllEnvs();
        }
      }
    }, 120000);

    async function fixture() {
      const actor = {
        userId: randomUUID(),
        clerkUserId: `native-research-${randomUUID()}`,
        sessionId: "owned-research-native",
      } as Actor;
      const workspaceId = randomUUID();
      await client`INSERT INTO users(id,clerk_user_id) VALUES(${actor.userId},${actor.clerkUserId})`;
      await client.begin(async (tx) => {
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Owned research accounting fixture',${actor.userId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${actor.userId})`;
      });
      let owner: WorkspaceContext | undefined;
      await db.transaction(async (tx) => {
        const enrollment = await beginPilotEnrollmentInTransaction(tx, actor);
        owner = await requireWorkspaceInTransaction(
          tx,
          actor,
          workspaceId,
          "owner",
        );
        const operationId = randomUUID();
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
          owner,
          { source: "owner_enrollment", operationId },
          enrollment,
          { "storage.bytes": createCreativePilotStorageOpeningCollector() },
        );
      });
      if (!owner) throw new Error("Missing native owner");
      return { actor, workspaceId, owner };
    }
    const input = (): PilotResearchReservationInput => ({
      operationId: randomUUID(),
      jobId: randomUUID(),
      idempotencyKey: `research-${randomUUID()}`,
      canonicalIntent: '{"protocol":"controlled-accounting-only"}',
    });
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
    const verifier: PilotProducerEvidenceVerifier = {
      producer: "intelligence",
      async verifyPersistedEvidenceInTransaction(tx, capability, command) {
        assertServiceCapability(capability, "intelligence.jobs.run");
        const facts = await tx.execute(sql`
        SELECT f.id,f.outcome,r.job_or_resource_id,l.requested::text
        FROM controlled_research_facts f JOIN billing_pilot_reservations r ON r.id=f.reservation_id AND r.workspace_id=f.workspace_id AND r.operation_id=f.operation_id
        JOIN billing_pilot_reservation_lines l ON l.reservation_id=r.id AND l.workspace_id=r.workspace_id AND l.meter='intelligence.research'
        WHERE r.id=${command.reservationId}::uuid AND r.operation_id=${command.producerOperationId}::uuid AND f.revision=${command.evidenceRevision} AND r.producer='intelligence' AND r.policy_hash=${PILOT_POLICY_HASH}`);
        if (facts.length !== 1 || facts[0]?.requested !== "1")
          throw new Error("controlled_fact_binding_missing");
        const fact = facts[0];
        const proof: PilotVerifiedSettlementLine = {
          meter: "intelligence.research",
          originallyHeld: "1",
          approvedGrowth: "0",
          committed: fact.outcome === "capture" ? "1" : "0",
          released: fact.outcome === "release" ? "1" : "0",
          stillHeld: "0",
          resourceId: String(fact.job_or_resource_id),
          evidenceId: String(fact.id),
          producerVersion: 1,
          evidenceRevision: command.evidenceRevision,
          resultHash: createHash("sha256")
            .update(`${fact.id}:${fact.outcome}`)
            .digest("hex"),
        };
        return {
          producer: "intelligence",
          producerOperationId: command.producerOperationId,
          lines: [proof],
        };
      },
    };
    const runtime = createPilotResearchRuntime({ intelligence: verifier });
    async function reserve(
      f: Awaited<ReturnType<typeof fixture>>,
      command = input(),
    ) {
      const receipt = await db.transaction((tx) =>
        runtime.withAdmissionInTransaction(tx, f.owner, async (scope) => {
          const result = await scope.prepareInTransaction(tx, f.owner, command);
          if (result.kind === "replay") return result.receipt;
          return scope.commitInTransaction(tx, f.owner, result.prepared);
        }),
      );
      return { command, receipt };
    }
    async function image(workspaceId: string) {
      const [state] = await client`
      SELECT u.used::text,u.held::text,u.version::text,
        (SELECT count(*)::int FROM billing_pilot_reservations WHERE workspace_id=${workspaceId}) AS reservations,
        (SELECT count(*)::int FROM billing_pilot_reservation_lines WHERE workspace_id=${workspaceId}) AS lines,
        (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${workspaceId}) AS audits,
        (SELECT count(*)::int FROM controlled_research_facts WHERE workspace_id=${workspaceId}) AS facts
      FROM billing_pilot_usage u WHERE workspace_id=${workspaceId} AND meter='intelligence.research'`;
      return state;
    }

    it("preserves generic reserve, full-meter exact replay and conflicting-key rollback", async () => {
      const f = await fixture();
      const command = input();
      const first = await db.transaction((tx) =>
        reservePilotActionInTransaction(tx, f.owner, generic(command, "20")),
      );
      const before = await image(f.workspaceId);
      expect(before).toMatchObject({
        used: "0",
        held: "20",
        reservations: 1,
        lines: 1,
      });
      expect(
        await db.transaction((tx) =>
          reservePilotActionInTransaction(tx, f.owner, generic(command, "20")),
        ),
      ).toEqual(first);
      await expect(
        db.transaction((tx) =>
          reservePilotActionInTransaction(
            tx,
            f.owner,
            generic({ ...command, jobId: randomUUID() }, "20"),
          ),
        ),
      ).rejects.toThrow();
      expect(await image(f.workspaceId)).toEqual(before);
    });

    it("replays the original scoped reservation at full quota and rejects a foreign AppTx token", async () => {
      const f = await fixture();
      const original = await reserve(f);
      await db.transaction((tx) =>
        reservePilotActionInTransaction(tx, f.owner, generic(input(), "19")),
      );
      const before = await image(f.workspaceId);
      expect((await reserve(f, original.command)).receipt).toEqual(
        original.receipt,
      );
      expect(await image(f.workspaceId)).toEqual(before);
      const other = await fixture();
      await db.transaction((tx) =>
        runtime.withAdmissionInTransaction(tx, other.owner, async (scope) => {
          const result = await scope.prepareInTransaction(
            tx,
            other.owner,
            input(),
          );
          if (result.kind !== "prepared")
            throw new Error("Expected preparation");
          await db.transaction(async (foreignTx) => {
            await expect(
              scope.commitInTransaction(
                foreignTx,
                other.owner,
                result.prepared,
              ),
            ).rejects.toThrow(/scope_invalid/);
          });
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
              await tx.execute(
                sql`INSERT INTO controlled_research_facts VALUES(${randomUUID()}::uuid,${f.workspaceId}::uuid,${result.prepared.reservationId}::uuid,${command.operationId}::uuid,'rollback','capture')`,
              );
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
              const result = await scope.prepareInTransaction(
                tx,
                f.owner,
                input(),
              );
              if (result.kind !== "prepared")
                throw new Error("Expected preparation");
              if (change === "usage")
                await reservePilotActionInTransaction(
                  tx,
                  f.owner,
                  generic(input(), "20"),
                );
              if (change === "owner")
                await tx.execute(
                  sql`UPDATE identity_workspaces SET owner_user_id=${replacement}::uuid WHERE id=${f.workspaceId}::uuid`,
                );
              if (change === "revoke")
                await tx.execute(
                  sql`UPDATE billing_pilot_grants SET state='revoked',revoked_at=now() WHERE workspace_id=${f.workspaceId}::uuid`,
                );
              await scope.commitInTransaction(tx, f.owner, result.prepared);
            }),
          ),
        ).rejects.toThrow();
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
        await client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=now() WHERE workspace_id=${f.workspaceId}`;
        const evidence = {
          reservationId: original.receipt.reservationId,
          producerOperationId: original.command.operationId,
          evidenceRevision: "controlled-final-1",
        };
        const capability = serviceCapabilityForCli("intelligence.jobs.run");
        await db.transaction((tx) =>
          runtime.withTerminalInTransaction(
            tx,
            capability,
            evidence,
            async (scope) => {
              await tx.execute(
                sql`INSERT INTO controlled_research_facts VALUES(${randomUUID()}::uuid,${f.workspaceId}::uuid,${evidence.reservationId}::uuid,${evidence.producerOperationId}::uuid,${evidence.evidenceRevision},${outcome})`,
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
              if (!usage || !line)
                throw new Error("Missing native usage/proof");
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
              const result = await scope.prepareInTransaction(
                tx,
                f.owner,
                input(),
              );
              if (result.kind !== "prepared")
                throw new Error("Expected preparation");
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
  },
);
