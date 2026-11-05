import { createHash } from "node:crypto";
import { getTableName, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import type { PilotReservationCommand } from "../application/pilot-ports";
import {
  PILOT_POLICY,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "../domain/pilot-policy";
import {
  lockPilotSettlementWorkspaceInTransaction,
  reservePilotActionInTransaction,
} from "./pilot-repository";
import { createPilotResearchRuntime } from "./pilot-runtime";

const controls = vi.hoisted(() => ({ events: [] as string[] }));
vi.mock("@/lib/auth/workspace", () => ({
  requireWorkspaceInTransaction: async (
    _tx: unknown,
    actor: unknown,
    workspaceId: string,
    required: string,
  ) => {
    controls.events.push(`workspace:${required}`);
    return { actor, workspaceId, role: "owner" };
  },
}));
vi.mock("@/lib/audit", () => ({
  registerAuditActions: vi.fn(),
  appendAuditReturningId: async () => {
    controls.events.push("audit");
    return "audit-id";
  },
}));
const owner = {
  workspaceId: "10000000-0000-4000-8000-000000000001",
  actor: {
    userId: "10000000-0000-4000-8000-000000000002",
    clerkUserId: "owner",
    sessionId: "session",
  },
  role: "owner",
} as WorkspaceContext;
const command: PilotReservationCommand = {
  operationId: "10000000-0000-4000-8000-000000000003",
  jobOrResourceId: "10000000-0000-4000-8000-000000000004",
  producer: "intelligence",
  idempotencyKey: "research-reservation-key",
  canonicalIntent: "{}",
  lines: [{ meter: "intelligence.research", units: "1" }],
};
const input = {
  operationId: command.operationId,
  jobId: command.jobOrResourceId,
  idempotencyKey: command.idempotencyKey,
  canonicalIntent: command.canonicalIntent,
};
const bound = () =>
  createPilotResearchRuntime({
    intelligence: {
      producer: "intelligence",
      verifyPersistedEvidenceInTransaction: vi.fn(),
    },
  });

/** Controlled query executor: proves call ordering/arithmetic inputs, not PostgreSQL constraints. */
function fixture(
  replay = false,
  terminal = false,
  bindingRead?: () => Promise<void>,
) {
  controls.events = [];
  const state = {
    used: BigInt(0),
    held: BigInt(0),
    grantState: "active",
    ownerId: owner.actor.userId,
    member: true,
    policyHash: PILOT_POLICY_HASH,
    writes: [] as { table: string; values: unknown }[],
  };
  const query = (kind: string, fields?: Record<string, unknown>) => {
    let table = "";
    let values: unknown;
    const chain = {
      from(value: never) {
        table = getTableName(value);
        return chain;
      },
      where() {
        return chain;
      },
      limit() {
        return chain;
      },
      orderBy() {
        return chain;
      },
      set(value: unknown) {
        values = value;
        return chain;
      },
      values(value: unknown) {
        values = value;
        return chain;
      },
      returning() {
        return chain;
      },
      for() {
        controls.events.push(`lock:${table}`);
        return chain;
      },
      // biome-ignore lint/suspicious/noThenProperty: models the deliberately awaitable Drizzle query builder.
      then(
        resolve: (rows: unknown[]) => unknown,
        reject?: (reason: unknown) => unknown,
      ) {
        return Promise.resolve()
          .then(async () => {
            if (
              terminal &&
              table === "billing_pilot_reservations" &&
              fields &&
              Object.keys(fields).length === 1 &&
              "operationId" in fields
            )
              await bindingRead?.();
            if (kind !== "select") {
              controls.events.push(`${kind}:${table}`);
              state.writes.push({ table, values });
              return [
                { id: (values as { id?: string })?.id ?? "generated-by-db" },
              ];
            }
            controls.events.push(`read:${table}`);
            if (terminal && table === "billing_pilot_grants")
              return [
                {
                  policyVersion: PILOT_POLICY_VERSION,
                  policyHash: PILOT_POLICY_HASH,
                  state: state.grantState,
                },
              ];
            if (terminal && table === "billing_pilot_reservations")
              return [
                {
                  id: "10000000-0000-4000-8000-000000000006",
                  workspaceId: owner.workspaceId,
                  grantId: "10000000-0000-4000-8000-000000000005",
                  producer: "intelligence",
                  policyHash: PILOT_POLICY_HASH,
                  operationId: command.operationId,
                  state: "held",
                },
              ];
            if (terminal && table === "billing_pilot_reservation_lines")
              return [
                {
                  meter: "intelligence.research",
                  requested: BigInt(1),
                  producerVersion: BigInt(0),
                },
              ];
            if (table === "billing_pilot_usage")
              return [
                {
                  kind: "lifetime",
                  limit: BigInt(20),
                  used: state.used,
                  held: state.held,
                },
              ];
            if (table === "billing_pilot_reservation_lines")
              return [{ meter: "intelligence.research", requested: BigInt(1) }];
            if (table === "billing_pilot_reservations" && replay)
              return [
                {
                  id: "replayed-id",
                  operationId: command.operationId,
                  jobOrResourceId: command.jobOrResourceId,
                  state: "held",
                  policyHash: PILOT_POLICY_HASH,
                  intentHash: createHash("sha256").update("{}").digest("hex"),
                },
              ];
            if (fields && table === "billing_pilot_reservations") return [];
            return [];
          })
          .then(resolve, reject);
      },
    };
    return {
      chain,
      setTable(value: never) {
        table = getTableName(value);
        return chain;
      },
    };
  };
  const tx = {
    async execute(statement: SQL) {
      const text = new PgDialect().sqlToQuery(statement).sql;
      if (text.includes("billing_pilot_policies"))
        return [
          { policy_hash: state.policyHash, policy_document: PILOT_POLICY },
        ];
      if (text.includes("billing_pilot_grants")) {
        controls.events.push(
          text.includes("FOR UPDATE") ? "lock:grant" : "read:grant",
        );
        return [
          {
            id: "10000000-0000-4000-8000-000000000005",
            workspace_id: owner.workspaceId,
            policy_version: PILOT_POLICY_VERSION,
            policy_hash: PILOT_POLICY_HASH,
            state: state.grantState,
          },
        ];
      }
      if (text.includes("identity_workspaces"))
        return [{ owner_user_id: state.ownerId, member: state.member }];
      throw new Error(`Unexpected SQL ${text}`);
    },
    select(fields?: Record<string, unknown>) {
      return query("select", fields).chain;
    },
    insert(table: never) {
      return query("insert").setTable(table);
    },
    update(table: never) {
      return query("update").setTable(table);
    },
  } as unknown as AppTx;
  return { tx, state };
}

describe("ordered research reservation adapter", () => {
  it("retains public generic member reserve and audit ordering", async () => {
    const f = fixture();
    expect(
      await reservePilotActionInTransaction(f.tx, owner, command),
    ).toMatchObject({ reservationId: "generated-by-db", state: "held" });
    expect(controls.events[0]).toBe("workspace:member");
    expect(controls.events.slice(-4)).toEqual([
      "insert:billing_pilot_reservations",
      "insert:billing_pilot_reservation_lines",
      "update:billing_pilot_usage",
      "audit",
    ]);
  });
  it.each(["generic", "research"])(
    "permits full-meter exact replay through %s entry without new writes",
    async (mode) => {
      const f = fixture(true);
      f.state.used = BigInt(20);
      const receipt =
        mode === "generic"
          ? await reservePilotActionInTransaction(f.tx, owner, command)
          : await bound().withAdmissionInTransaction(
              f.tx,
              owner,
              async (scope) => {
                const prepared = await scope.prepareInTransaction(
                  f.tx,
                  owner,
                  input,
                );
                if (prepared.kind !== "replay")
                  throw new Error("Expected durable replay");
                return prepared.receipt;
              },
            );
      expect(receipt.reservationId).toBe("replayed-id");
      expect(f.state.writes).toEqual([]);
      expect(controls.events).not.toContain("audit");
    },
  );
  it("takes the prefix before producer work and commits the prepared UUID before audit", async () => {
    const f = fixture();
    await bound().withAdmissionInTransaction(f.tx, owner, async (scope) => {
      expect(controls.events.slice(0, 3)).toEqual([
        "workspace:owner",
        "lock:grant",
        "lock:billing_pilot_usage",
      ]);
      const result = await scope.prepareInTransaction(f.tx, owner, input);
      if (result.kind !== "prepared")
        throw new Error("Expected new preparation");
      controls.events.push("producer-family-and-receipt");
      const receipt = await scope.commitInTransaction(
        f.tx,
        owner,
        result.prepared,
      );
      expect(receipt.reservationId).toBe(result.prepared.reservationId);
      expect(f.state.writes[0]?.values).toMatchObject({
        id: result.prepared.reservationId,
        producer: "intelligence",
      });
      const afterProducer = controls.events.slice(
        controls.events.indexOf("producer-family-and-receipt") + 1,
      );
      expect(
        afterProducer.some(
          (event) =>
            event.startsWith("lock:") || event.startsWith("workspace:"),
        ),
      ).toBe(false);
      expect(afterProducer.at(-1)).toBe("audit");
    });
  });
  it.each(["quota", "revoked", "owner", "member", "policy"])(
    "rechecks %s changed by the same transaction before commit",
    async (change) => {
      const f = fixture();
      await expect(
        bound().withAdmissionInTransaction(f.tx, owner, async (scope) => {
          const result = await scope.prepareInTransaction(f.tx, owner, input);
          if (result.kind !== "prepared")
            throw new Error("Expected new preparation");
          if (change === "quota") f.state.used = BigInt(20);
          else if (change === "owner")
            f.state.ownerId = "foreign" as typeof f.state.ownerId;
          else if (change === "member") f.state.member = false;
          else if (change === "policy") f.state.policyHash = "foreign";
          else f.state.grantState = "revoked";
          await scope.commitInTransaction(f.tx, owner, result.prepared);
        }),
      ).rejects.toThrow();
      expect(f.state.writes).toEqual([]);
      expect(controls.events).not.toContain("audit");
    },
  );
  it.each(["capture", "unknown", "growth"])(
    "uses the registered terminal verifier and rejects %s when nonfinal or growing",
    async (outcome) => {
      const oldToken = process.env.INTERNAL_JOB_TOKEN;
      const oldScopes = process.env.INTERNAL_JOB_SCOPES;
      process.env.INTERNAL_JOB_TOKEN = "x".repeat(64);
      process.env.INTERNAL_JOB_SCOPES = "intelligence.jobs.run";
      try {
        const f = fixture(false, true);
        f.state.held = BigInt(1);
        f.state.grantState = "revoked";
        const capability = serviceCapabilityForCli("intelligence.jobs.run");
        const evidence = {
          reservationId: "10000000-0000-4000-8000-000000000006",
          producerOperationId: command.operationId,
          evidenceRevision: "final-1",
        };
        const verifier = vi.fn(async () => ({
          producer: "intelligence" as const,
          producerOperationId: command.operationId,
          lines: [
            {
              meter: "intelligence.research" as const,
              originallyHeld: "1",
              approvedGrowth: outcome === "growth" ? "1" : "0",
              committed: outcome === "unknown" ? "0" : "1",
              released: "0",
              stillHeld: outcome === "unknown" ? "1" : "0",
              resourceId: command.jobOrResourceId,
              evidenceId: "aggregate-1",
              producerVersion: 1,
              evidenceRevision: "final-1",
              resultHash: "a".repeat(64),
            },
          ],
        }));
        const runtime = createPilotResearchRuntime({
          intelligence: {
            producer: "intelligence",
            verifyPersistedEvidenceInTransaction: verifier,
          },
        });
        const pending = runtime.withTerminalInTransaction(
          f.tx,
          capability,
          evidence,
          async (scope) => {
            controls.events.push("producer-finality");
            f.state.used = BigInt(4);
            return scope.settleInTransaction(f.tx, capability, evidence);
          },
        );
        if (outcome === "capture") {
          await expect(pending).resolves.toEqual({ state: "captured" });
          const usageWrite = f.state.writes.find(
            (write) => write.table === "billing_pilot_usage",
          );
          expect(usageWrite?.values).toMatchObject({
            used: BigInt(5),
            held: BigInt(0),
          });
          const tail = controls.events.slice(
            controls.events.indexOf("producer-finality") + 1,
          );
          expect(tail).not.toContain("lock:grant");
          expect(tail).not.toContain("lock:billing_pilot_usage");
          expect(tail.at(-1)).toBe("audit");
        } else {
          await expect(pending).rejects.toThrow(/original one-unit hold/);
          expect(f.state.writes).toEqual([]);
        }
        expect(verifier).toHaveBeenCalledWith(f.tx, capability, evidence);
      } finally {
        if (oldToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
        else process.env.INTERNAL_JOB_TOKEN = oldToken;
        if (oldScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
        else process.env.INTERNAL_JOB_SCOPES = oldScopes;
      }
    },
  );
  it("rejects capability disabled during final binding read before invoking a fresh terminal callback", async () => {
    const oldToken = process.env.INTERNAL_JOB_TOKEN;
    const oldScopes = process.env.INTERNAL_JOB_SCOPES;
    process.env.INTERNAL_JOB_TOKEN = "x".repeat(64);
    process.env.INTERNAL_JOB_SCOPES = "intelligence.jobs.run";
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let pending: Promise<unknown> | undefined;
    try {
      const f = fixture(false, true, async () => {
        entered();
        await gate;
      });
      f.state.held = BigInt(1);
      const capability = serviceCapabilityForCli("intelligence.jobs.run");
      const run = vi.fn(async () => {
        f.state.writes.push({ table: "producer", values: "must-not-run" });
      });
      pending = bound().withTerminalInTransaction(
        f.tx,
        capability,
        {
          reservationId: "10000000-0000-4000-8000-000000000006",
          producerOperationId: command.operationId,
        },
        run,
      );
      await waiting;
      expect(controls.events).toContain("lock:billing_pilot_usage");
      expect(run).not.toHaveBeenCalled();
      process.env.INTERNAL_JOB_SCOPES = "";
      release();
      await expect(pending).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(run).not.toHaveBeenCalled();
      expect(f.state.writes).toEqual([]);
    } finally {
      release();
      if (pending) await Promise.allSettled([pending]);
      if (oldToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = oldToken;
      if (oldScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = oldScopes;
    }
  });
  it("revalidates service capability after the workspace wait", async () => {
    const oldToken = process.env.INTERNAL_JOB_TOKEN;
    const oldScopes = process.env.INTERNAL_JOB_SCOPES;
    process.env.INTERNAL_JOB_TOKEN = "x".repeat(64);
    process.env.INTERNAL_JOB_SCOPES = "intelligence.jobs.run";
    try {
      const capability = serviceCapabilityForCli("intelligence.jobs.run");
      const tx = {
        execute: async () => {
          process.env.INTERNAL_JOB_SCOPES = "";
          return [{ id: owner.workspaceId }];
        },
      } as unknown as AppTx;
      await expect(
        lockPilotSettlementWorkspaceInTransaction(
          tx,
          capability,
          "intelligence",
          owner.workspaceId,
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      if (oldToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = oldToken;
      if (oldScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = oldScopes;
    }
  });
});
