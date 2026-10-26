import { createHash, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { readProvisioningCaptureResultOnAppTx } from "./provisioning-capture-projection";

const claim = {
  outboxId: "10000000-0000-4000-8000-000000000001",
  operationId: "10000000-0000-4000-8000-000000000002",
  workspaceId: "10000000-0000-4000-8000-000000000003",
  orderId: "10000000-0000-4000-8000-000000000004",
  originalInitiatorId: "10000000-0000-4000-8000-000000000005",
  eventId: "10000000-0000-4000-8000-000000000006",
  leaseOwner: "capture-projection-test-worker",
  fenceVersion: 2,
} as const;

const paymentOperationId = "20000000-0000-4000-8000-000000000001";
const supplierOperationId = "20000000-0000-4000-8000-000000000002";
const supplierEvidenceId = "20000000-0000-4000-8000-000000000003";
const supplierEvidenceRef = "supplier-delivery-reference";
const deliveredAt = "2026-10-26T12:00:00.000Z";
const originalOutboxPayload = {
  operationId: paymentOperationId,
  requestId: claim.operationId,
  amountMinor: "1200",
  expectedVersion: 4,
  supplierEvidenceId,
  supplierEvidenceRevision: 2,
  supplierEvidenceHash: "",
};

const previousEnvironment = {
  token: process.env.INTERNAL_JOB_TOKEN,
  scopes: process.env.INTERNAL_JOB_SCOPES,
};

afterEach(() => {
  if (previousEnvironment.token === undefined)
    delete process.env.INTERNAL_JOB_TOKEN;
  else process.env.INTERNAL_JOB_TOKEN = previousEnvironment.token;
  if (previousEnvironment.scopes === undefined)
    delete process.env.INTERNAL_JOB_SCOPES;
  else process.env.INTERNAL_JOB_SCOPES = previousEnvironment.scopes;
});

function sha256(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function captureHash(revision: number) {
  return sha256([
    paymentOperationId,
    claim.workspaceId,
    claim.orderId,
    supplierEvidenceId,
    revision,
    deliveredAt,
  ]);
}

function eventHash(payload: Record<string, unknown>) {
  return sha256({
    operationId: payload.operationId,
    status: payload.status,
    externalReference: payload.externalReference ?? null,
    evidenceRef: payload.evidenceRef ?? null,
    sourceVersion: payload.sourceVersion ?? null,
    unitId: payload.unitId ?? null,
    platform: payload.platform ?? null,
  });
}

function fixture(input?: {
  quoteSnapshot?: unknown;
  proofHash?: string;
  eventStatus?: string;
  leaseValid?: boolean;
  billingOutboxState?: string;
  orderRecovery?: string;
  effectSupplierEvidenceId?: string;
  originUnit?: boolean;
}) {
  const supplierPayload = {
    operationId: supplierOperationId,
    status: "delivered",
    externalReference: "supplier-order-reference",
    evidenceRef: supplierEvidenceRef,
    sourceVersion: "7",
    unitId: "supplier-unit-reference",
    platform: "tiktok",
  };
  const historicalHash = input?.proofHash ?? captureHash(2);
  const capturePayload = {
    ...originalOutboxPayload,
    supplierEvidenceHash: historicalHash,
  };
  const executeRows: unknown[][] = [
    [
      {
        operation_id: paymentOperationId,
        workspace_id: claim.workspaceId,
        order_id: claim.orderId,
        initiator_user_id: claim.originalInitiatorId,
      },
    ],
    [
      {
        operation_id: paymentOperationId,
        workspace_id: claim.workspaceId,
        order_id: claim.orderId,
        kind: "checkout",
        provider_namespace: "purchase-payment",
      },
    ],
    [{ id: claim.workspaceId }],
    [
      {
        id: "30000000-0000-4000-8000-000000000001",
        operation_id: paymentOperationId,
        workspace_id: claim.workspaceId,
        order_id: claim.orderId,
        initiator_user_id: claim.originalInitiatorId,
        amount_minor: "1200",
        currency: "USD",
        state: "paid",
        paid_minor: "1200",
        refunded_minor: "0",
        pending_refund_minor: "0",
        evidence_version: 6,
        provider: "stripe",
        provider_payment_id: "cs_test_captureprojection123",
        checkout_session_id: "cs_test_captureprojection123",
      },
    ],
    [
      {
        request_id: claim.operationId,
        kind: "capture",
        amount_minor: "1200",
        state: "confirmed",
        initiator_user_id: claim.originalInitiatorId,
        expected_version: 4,
        supplier_evidence_id:
          input?.effectSupplierEvidenceId ?? supplierEvidenceId,
        supplier_evidence_revision: 2,
        supplier_evidence_hash: historicalHash,
      },
    ],
    [
      {
        id: "30000000-0000-4000-8000-000000000002",
        kind: "purchase_capture",
        state: input?.billingOutboxState ?? "completed",
        effect_key: `purchase:${paymentOperationId}:capture:${claim.operationId}`,
        payload: capturePayload,
      },
    ],
    [
      {
        operation_id: paymentOperationId,
        workspace_id: claim.workspaceId,
        order_id: claim.orderId,
        kind: "checkout",
        provider_namespace: "purchase-payment",
      },
    ],
    [
      {
        id: supplierEvidenceId,
        provider_namespace: "supplier",
        event_id: `${supplierOperationId}:7`,
        payload_digest: eventHash(supplierPayload),
        received_at: new Date(deliveredAt),
        sanitized_payload: supplierPayload,
        evidence_ref: supplierEvidenceRef,
        authentication_metadata: {
          transport: "https",
          authentication: "supplier_api_bearer",
        },
        operation_id: supplierOperationId,
        source_version: "7",
        processing_status: input?.eventStatus ?? "processed",
      },
    ],
    [
      {
        operation_id: supplierOperationId,
        workspace_id: claim.workspaceId,
        order_id: claim.orderId,
        kind: "submit",
        provider_namespace: "supplier",
        request_hash: "immutable-original-request-hash",
        dispatch_status: "unknown",
      },
    ],
    input?.originUnit === false
      ? []
      : [
          {
            id: "40000000-0000-4000-8000-000000000001",
            supplier_id: "supplier-one",
            external_unit_id: "supplier-unit-reference",
            platform: "tiktok",
            state: "delivered",
            source_evidence_ref: supplierEvidenceRef,
            origin_workspace_id: claim.workspaceId,
            origin_order_id: claim.orderId,
          },
        ],
    [],
    [
      {
        id: "40000000-0000-4000-8000-000000000001",
        supplier_id: "supplier-one",
        external_unit_id: "supplier-unit-reference",
        platform: "tiktok",
        state: "delivered",
        source_evidence_ref: supplierEvidenceRef,
        origin_workspace_id: claim.workspaceId,
        origin_order_id: claim.orderId,
      },
    ],
  ];
  const selectRows: unknown[][] = [
    [
      {
        id: claim.orderId,
        workspaceId: claim.workspaceId,
        creatorActorId: claim.originalInitiatorId,
        version: 93,
        payment: "pending",
        fulfillment: "fulfilled",
        recovery: input?.orderRecovery ?? "clear",
        cancelRequestedAt: null,
        quotePriceMinor: 1200,
        currency: "USD",
        quoteSnapshot: input?.quoteSnapshot ?? {
          supplierId: "supplier-one",
          platform: "tiktok",
          priceMinor: 1200,
          currency: "USD",
        },
        billingAuthorizationRef: "cs_test_captureprojection123",
      },
    ],
    [
      {
        workspaceId: claim.workspaceId,
        orderId: claim.orderId,
        kind: "handoff",
        operationId: claim.operationId,
        providerNamespace: "purchase-payment",
        requestHash: `capture:${claim.orderId}:${supplierEvidenceRef}`,
        dispatchStatus: "dispatching",
        leaseOwner: claim.leaseOwner,
        leaseUntil: new Date(Date.now() + 60_000),
        fenceVersion: claim.fenceVersion,
      },
    ],
    input?.leaseValid === false
      ? []
      : [
          {
            id: claim.outboxId,
            eventId: claim.eventId,
            workspaceId: claim.workspaceId,
            orderId: claim.orderId,
            topic: "provisioning.payment.capture_lookup",
            payload: {
              operationId: claim.operationId,
              supplierEvidenceId,
              supplierEvidenceRef,
            },
            status: "leased",
            leaseOwner: claim.leaseOwner,
          },
        ],
  ];
  const execute = vi.fn(async () => executeRows.shift() ?? []);
  let selectionIndex = 0;
  const select = vi.fn(() => {
    const rows = selectRows[selectionIndex++] ?? [];
    const builder = {
      from: () => builder,
      where: () => builder,
      for: () => builder,
      limit: async () => rows,
    };
    return builder;
  });
  return {
    tx: { execute, select } as unknown as AppTx,
    execute,
    select,
  };
}

function enabledCapability() {
  process.env.INTERNAL_JOB_TOKEN =
    "capture-projection-unit-test-token-0123456789";
  process.env.INTERNAL_JOB_SCOPES = "provisioning.jobs.run";
  return serviceCapabilityForCli("provisioning.jobs.run");
}

describe("readProvisioningCaptureResultOnAppTx", () => {
  it("requires an authentic enabled Provisioning capability before database reads", async () => {
    const capability = enabledCapability();
    const execute = vi.fn(async () => []);
    const builder = {
      from: () => builder,
      where: () => builder,
      for: () => builder,
      limit: async () => [],
    };
    const select = vi.fn(() => builder);
    const tx = { execute, select } as unknown as AppTx;

    await expect(
      readProvisioningCaptureResultOnAppTx(tx, capability, claim),
    ).resolves.toEqual({ state: "unresolved", claimValid: false });
    expect(execute).toHaveBeenCalledTimes(3);

    process.env.INTERNAL_JOB_SCOPES = "";
    await expect(
      readProvisioningCaptureResultOnAppTx(tx, capability, claim),
    ).rejects.toThrow("Service purpose is disabled");
    expect(execute).toHaveBeenCalledTimes(3);
  });

  it("rejects caller-shaped capabilities before touching the supplied AppTx", async () => {
    const tx = { execute: vi.fn(async () => []) } as unknown as AppTx;
    process.env.INTERNAL_JOB_SCOPES = "provisioning.jobs.run";

    await expect(
      readProvisioningCaptureResultOnAppTx(
        tx,
        { purpose: "provisioning.jobs.run" } as never,
        claim,
      ),
    ).rejects.toThrow("Service purpose is disabled");
    expect(tx.execute).not.toHaveBeenCalled();
  });

  it("rejects malformed UUID claim locators before SQL can abort a worker batch", async () => {
    const capability = enabledCapability();
    const { tx, execute, select } = fixture();

    await expect(
      readProvisioningCaptureResultOnAppTx(tx, capability, {
        ...claim,
        orderId: "not-a-uuid",
      }),
    ).resolves.toEqual({ state: "unresolved", claimValid: false });
    expect(execute).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  });

  it("accepts the exact historical capture chain without confusing its three event identities", async () => {
    enabledCapability();
    const { tx } = fixture();
    const result = await readProvisioningCaptureResultOnAppTx(
      tx,
      serviceCapabilityForCli("provisioning.jobs.run"),
      claim,
    );

    expect(result).toEqual({
      state: "captured",
      paymentEvidenceId: "30000000-0000-4000-8000-000000000001",
      paymentVersion: 6,
      operationId: paymentOperationId,
      captureRequestId: claim.operationId,
      paidMinor: "1200",
      refundedMinor: "0",
      refundPending: false,
      supplierEvidenceProcessingStatus: "processed",
      preserveHold: false,
      confirmationPendingRequiresAttribution: false,
      orderVersion: 93,
      orderPayment: "pending",
      orderRecovery: "clear",
      orderFulfillment: "fulfilled",
      orderCancelRequestedAt: null,
    });
    expect(claim.eventId).not.toBe(supplierEvidenceId);
    expect(`${supplierOperationId}:7`).not.toBe(supplierEvidenceId);
    expect(claim.eventId).not.toBe(`${supplierOperationId}:7`);
  });

  it("retains historical capture truth while surfacing later supplier quarantine as a hold", async () => {
    enabledCapability();
    const { tx } = fixture({ eventStatus: "quarantined" });
    const result = await readProvisioningCaptureResultOnAppTx(
      tx,
      serviceCapabilityForCli("provisioning.jobs.run"),
      claim,
    );

    expect(result).toMatchObject({
      state: "captured",
      supplierEvidenceProcessingStatus: "quarantined",
      preserveHold: true,
    });
  });

  it("holds historical capture truth when the origin unit history is missing", async () => {
    enabledCapability();
    const { tx } = fixture({ originUnit: false });
    const result = await readProvisioningCaptureResultOnAppTx(
      tx,
      serviceCapabilityForCli("provisioning.jobs.run"),
      claim,
    );

    expect(result).toMatchObject({
      state: "captured",
      preserveHold: true,
      paymentEvidenceId: "30000000-0000-4000-8000-000000000001",
      paidMinor: "1200",
      refundedMinor: "0",
    });
  });

  it("separates attributable confirmation-pending from a hard hold", async () => {
    enabledCapability();
    const { tx } = fixture({ orderRecovery: "confirmation_pending" });
    const result = await readProvisioningCaptureResultOnAppTx(
      tx,
      serviceCapabilityForCli("provisioning.jobs.run"),
      claim,
    );

    expect(result).toMatchObject({
      state: "captured",
      preserveHold: false,
      confirmationPendingRequiresAttribution: true,
    });
  });

  it.each([
    [
      "quote",
      { quoteSnapshot: { supplierId: "other", platform: "instagram" } },
    ],
    ["historical hash", { proofHash: "f".repeat(64) }],
    ["capture effect evidence id", { effectSupplierEvidenceId: randomUUID() }],
    ["expired outbox lease", { leaseValid: false }],
    ["uncompleted Billing outbox", { billingOutboxState: "retry" }],
  ] as const)(
    "holds a capture chain with a mismatched %s",
    async (_label, options) => {
      enabledCapability();
      const { tx } = fixture(options);
      await expect(
        readProvisioningCaptureResultOnAppTx(
          tx,
          serviceCapabilityForCli("provisioning.jobs.run"),
          claim,
        ),
      ).resolves.toEqual({
        state: "unresolved",
        claimValid:
          _label !== "quote" &&
          !("leaseValid" in options && options.leaseValid === false),
        ...(_label === "quote" ||
        ("leaseValid" in options && options.leaseValid === false)
          ? {}
          : { orderVersion: 93, orderRecovery: "clear" }),
      });
    },
  );
});
