import { describe, expect, it } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type {
  PilotPreparedOwnerCapacity,
  PilotPreparedOwnerCapacityView,
  PilotSealedOwnerCapacityProof,
} from "@/modules/billing/application/pilot-ports";
import type { IntelligenceRepository } from "../infrastructure/drizzle-repository";
import {
  createIntelligenceHandlers,
  type IntelligencePilotOwnerWorkflowPorts,
  type IntelligenceRuntime,
} from "./handlers";

const workspaceId = "10000000-0000-4000-8000-000000000001";
const actorId = "10000000-0000-4000-8000-000000000002";
const resourceId = "10000000-0000-4000-8000-000000000003";
const auditId = "10000000-0000-4000-8000-000000000004";
const view: PilotPreparedOwnerCapacityView = Object.freeze({
  domainOperation: "intelligence.competitor.create",
  requestKey: "pilot-owner-test-key-00001",
  requestDigest: "a".repeat(64),
  grantId: "10000000-0000-4000-8000-000000000005",
  allocationId: "10000000-0000-4000-8000-000000000006",
  lifecycleGeneration: "1",
  resourceId,
  operationId: "10000000-0000-4000-8000-000000000007",
  reservationId: "10000000-0000-4000-8000-000000000008",
  openingManifestId: null,
  openingEntryOrdinal: null,
  backing: "pilot_reservation",
});

function request(method: "POST" | "DELETE", body: unknown) {
  return new Request(
    `https://local.test/api/intelligence/workspaces/${workspaceId}/competitors${method === "DELETE" ? `/${resourceId}` : ""}`,
    {
      method,
      headers: {
        "content-type": "application/json",
        origin: "https://local.test",
        "sec-fetch-site": "same-origin",
        "idempotency-key": "pilot-owner-test-key-00001",
      },
      body: JSON.stringify(body),
    },
  );
}

function fixture(
  options: {
    bind?: boolean;
    operation?: "create" | "archive";
    cancellations?: string[];
    cancellationRequests?: string[];
  } = {},
) {
  const order: string[] = [];
  const audits: unknown[] = [];
  const current: WorkspaceContext = {
    workspaceId: workspaceId as WorkspaceContext["workspaceId"],
    actor: {
      userId: actorId as WorkspaceContext["actor"]["userId"],
      clerkUserId: "test-owner",
      sessionId: "test-session",
    } as WorkspaceContext["actor"],
    role: "owner",
  };
  const repo = {
    async lockWorkspace() {
      order.push("workspace-lock");
    },
    async lockReceiptScope() {},
    async findReceipt() {
      return null;
    },
    async patchCompetitor() {
      return {
        id: resourceId,
        version: 2,
        name: "Changed",
        cancelledResearchJobIds: options.cancellations ?? [],
        cancellationRequestedJobIds: options.cancellationRequests ?? [],
      };
    },
    async listCompetitors() {
      return [];
    },
    async insertCompetitor() {
      order.push("resource-insert");
    },
    async saveReceipt() {
      order.push("receipt-save");
    },
    async getRetainedPilotCompetitor() {
      return {
        id: resourceId,
        name: "Competitor",
        website: null,
        description: "",
        metaPageId: null,
        version: 1,
        archivedAt: null,
      };
    },
    async archiveCompetitor() {
      order.push("resource-archive");
      return {
        id: resourceId,
        version: 2,
        cancelledResearchJobIds: options.cancellations ?? [],
        cancellationRequestedJobIds: options.cancellationRequests ?? [],
      };
    },
  } as unknown as IntelligenceRepository;
  const prepared = Object.freeze({}) as PilotPreparedOwnerCapacity;
  const proof = Object.freeze({}) as PilotSealedOwnerCapacityProof;
  const ownerPorts: IntelligencePilotOwnerWorkflowPorts = {
    async prepare(input) {
      order.push(`prepare:${input.domainOperation}`);
      return { state: "prepared", prepared };
    },
    inspect() {
      order.push("inspect");
      return view;
    },
    async readEvidence() {
      order.push("evidence-reload");
      return {
        resourceId,
        currentResourceVersion: options.operation === "archive" ? 2 : 1,
        active: options.operation !== "archive",
        domainReceiptId: "receipt-locator" as never,
      };
    },
    async verify(_prepared, evidence, actualAuditId) {
      order.push(`verify:${actualAuditId}:${evidence.currentResourceVersion}`);
      return proof;
    },
    async commit() {
      order.push("commit");
      return { state: "captured" };
    },
    async release() {
      order.push("release");
      return { state: "released" };
    },
  };
  const runtime: IntelligenceRuntime = {
    async requireActor() {
      return {
        userId: actorId,
        clerkUserId: "test-owner",
        sessionId: "test-session",
      };
    },
    async withWorkspace(_actor, _workspace, _required, run) {
      return run(
        { workspaceId, userId: actorId, role: "owner" },
        {} as never,
        current,
      );
    },
    ...(options.bind === false
      ? {}
      : {
          async withPilotOwnerCapacity(_tx, _current, run) {
            order.push("owner-scope");
            return run(ownerPorts);
          },
        }),
    guardMutation() {},
    repository: repo,
    idempotencySecret: "pilot-owner-unit-test-hmac-secret-32-bytes",
    config: {
      metaReady: false,
      tavilyReady: false,
      analysisReady: false,
      workerReady: false,
      billingReady: false,
      privacyReady: false,
      maxCompetitors: 10,
    },
    async queueJob() {
      throw new Error("not_used");
    },
    async appendAudit(_tx, event) {
      audits.push(event);
      order.push("audit");
    },
    async appendAuditReturningId() {
      order.push("audit-returned");
      return auditId;
    },
  };
  return { handlers: createIntelligenceHandlers(runtime), order, audits };
}

describe("Intelligence FirstOwner binding orchestration", () => {
  it("fails closed before resource insertion when the fixed runtime binding is absent", async () => {
    const { handlers, order } = fixture({ bind: false });
    const response = await handlers.createCompetitor(
      request("POST", { name: "Competitor" }),
      workspaceId,
    );
    expect(response.status).toBe(503);
    expect(order).toEqual([]);
  });

  it("uses the same owner transaction in prepared ID, actual audit, receipt, evidence, verify, then commit order", async () => {
    const { handlers, order } = fixture();
    const response = await handlers.createCompetitor(
      request("POST", { name: "Competitor" }),
      workspaceId,
    );
    expect(response.status).toBe(201);
    expect(order).toEqual([
      "owner-scope",
      "prepare:intelligence.competitor.create",
      "inspect",
      "workspace-lock",
      "resource-insert",
      "audit-returned",
      "receipt-save",
      "evidence-reload",
      `verify:${auditId}:1`,
      "commit",
    ]);
    expect((await response.json()).data.id).toBe(resourceId);
  });

  it("returns an archived owner result only after archive proof and release", async () => {
    const { handlers, order } = fixture({ operation: "archive" });
    const response = await handlers.archiveCompetitor(
      request("DELETE", { expectedVersion: 1 }),
      workspaceId,
      resourceId,
    );
    expect(response.status).toBe(200);
    expect(order).toEqual([
      "owner-scope",
      "prepare:intelligence.competitor.archive",
      "inspect",
      "resource-archive",
      "audit-returned",
      "receipt-save",
      "evidence-reload",
      `verify:${auditId}:2`,
      "release",
    ]);
    expect((await response.json()).data).toEqual({
      id: resourceId,
      version: 2,
      archived: true,
    });
  });
  it.each(["patch", "archive"] as const)(
    "audits %s Pilot cancellation requests separately from legacy cancellations and keeps IDs private",
    async (operation) => {
      const legacy = "20000000-0000-4000-8000-000000000001",
        pilot = "20000000-0000-4000-8000-000000000002";
      const f = fixture({
        operation: "archive",
        cancellations: [legacy],
        cancellationRequests: [pilot],
      });
      const response =
        operation === "archive"
          ? await f.handlers.archiveCompetitor(
              request("DELETE", { expectedVersion: 1 }),
              workspaceId,
              resourceId,
            )
          : await f.handlers.updateCompetitor(
              new Request(
                `https://local.test/api/intelligence/workspaces/${workspaceId}/competitors/${resourceId}`,
                {
                  method: "PATCH",
                  headers: {
                    "content-type": "application/json",
                    "idempotency-key": "pilot-patch-test-key-0001",
                  },
                  body: JSON.stringify({ expectedVersion: 1, name: "Changed" }),
                },
              ),
              workspaceId,
              resourceId,
            );
      expect(response.status).toBe(200);
      expect(f.audits).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: "research.cancelled",
            targetId: legacy,
            outcome: "cancelled",
          }),
          expect.objectContaining({
            action: "research.cancel_requested",
            targetId: pilot,
            outcome: "requested",
          }),
        ]),
      );
      const { data } = await response.json();
      expect(data).not.toHaveProperty("cancelledResearchJobIds");
      expect(data).not.toHaveProperty("cancellationRequestedJobIds");
    },
  );
});
