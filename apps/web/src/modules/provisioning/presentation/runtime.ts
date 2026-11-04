import "server-only";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import type { Actor } from "@/lib/auth/actor";
import { requireActor } from "@/lib/auth/actor";
import { requireWorkspace, withWorkspaceMutation } from "@/lib/auth/workspace";
import { getDb } from "@/lib/db";
import type { ServiceCapability } from "@/lib/jobs/service";
import {
  requireServiceCapability,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import type { BillingDatabase } from "@/modules/billing/application/credit-ledger";
import { createPurchasePaymentActions } from "@/modules/billing/application/purchase-payments";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import { createPostgresPurchasePaymentRepository } from "@/modules/billing/infrastructure/postgres-purchase-repository";
import { StripeAdapter } from "@/modules/billing/infrastructure/stripe-adapter";
import { stripeConfigFromEnvironment } from "@/modules/billing/infrastructure/stripe-environment";
import { StripePurchasePaymentProvider } from "@/modules/billing/infrastructure/stripe-purchase-provider";
import {
  authorizePurchasePaymentContext,
  createConfiguredPurchasePaymentPort,
  verifyProvisioningDeliveryOnAppTx,
} from "../adapters/billing-purchase-payment";
import type { SupplierPort } from "../adapters/supplier";
import { supplierFromEnvironment } from "../adapters/supplier";
import { runCaptureProjectionBatch } from "../application/capture-projection-runner";
import type {
  ProvisioningRepository,
  PurchaseAdmissionPort,
  PurchasePaymentPort,
} from "../application/ports";
import { runProvisioningJobBatch } from "../application/runner";
import { createDrizzleCaptureProjectionStore } from "../infrastructure/capture-projection-store";
import {
  createDrizzleProvisioningRepository,
  createDrizzleProvisioningRunnerStore,
} from "../infrastructure/drizzle-provisioning-repository";
import { createProvisioningHttpHandlers } from "./http-handlers";

function configuredSupplier(): SupplierPort {
  return {
    isConfigured: () => {
      try {
        supplierFromEnvironment();
        return true;
      } catch {
        return false;
      }
    },
    listOffers: (input) => supplierFromEnvironment().listOffers(input),
    submitOrder: (input) => supplierFromEnvironment().submitOrder(input),
    cancelOrder: (input) => supplierFromEnvironment().cancelOrder(input),
    lookup: (input) => supplierFromEnvironment().lookup(input),
  };
}

function atomicPurchaseAdmission(): PurchaseAdmissionPort {
  return {
    // The existing supplied-AppTx producer is available, but the approved purchase-plan mapping
    // is not. Replay remains available; new admissions stay closed until Billing binds policy.
    supportsAtomicIntent: true,
    resolveSupplierPolicyOnAppTx: async () => ({
      policyVersion: "provisioning-supplier/unconfigured-v1",
      decision: "unavailable",
      reason: "approved_supplier_mapping_missing",
    }),
    resolveEntitlementOnAppTx: async () => ({
      policyVersion: "provisioning-purchase/unconfigured-v1",
      decision: "unavailable",
      reason: "approved_purchase_entitlement_mapping_missing",
    }),
    resolveCurrencyOnAppTx: async () => ({
      policyVersion: "billing-currency/unconfigured-v1",
      decision: "unavailable",
      reason: "approved_purchase_currency_registry_missing",
    }),
    reservePurchaseIntentOnAppTx: async ({
      tx,
      actor,
      binding,
      orderAuthority,
    }) => {
      const billing = createBillingConsumerRuntime({});
      return billing.reservePurchaseIntentOnAppTx(
        tx,
        { kind: "identity", actor, workspaceId: binding.workspaceId },
        binding,
        orderAuthority,
      );
    },
  };
}

function configuredPurchasePayment(
  capability: ServiceCapability,
): PurchasePaymentPort {
  const stripeConfig = stripeConfigFromEnvironment();
  const actions = createPurchasePaymentActions({
    repository: createPostgresPurchasePaymentRepository(
      getDb() as unknown as BillingDatabase,
    ),
    provider: stripeConfig
      ? new StripePurchasePaymentProvider(new StripeAdapter(stripeConfig))
      : null,
    authorize: async (context, operationId, workspaceId) =>
      authorizePurchasePaymentContext(context, operationId, workspaceId),
    supplierEvidence: {
      verifyDeliveredOrder: (transaction, evidence) =>
        verifyProvisioningDeliveryOnAppTx(transaction, evidence),
    },
  });
  return createConfiguredPurchasePaymentPort({ capability, actions });
}

function lazyProvisioningRepository(): ProvisioningRepository {
  return new Proxy({} as ProvisioningRepository, {
    get: (_target, property) => {
      if (typeof property !== "string") return undefined;
      return (...args: unknown[]) => {
        const repository = createDrizzleProvisioningRepository(getDb());
        const method = repository[property as keyof ProvisioningRepository] as
          | ((...values: unknown[]) => unknown)
          | undefined;
        if (typeof method !== "function")
          throw new Error("Provisioning repository method is unavailable");
        return method.apply(repository, args);
      };
    },
  });
}

export function getProvisioningHandlers() {
  const supplierId = process.env.PROVISIONING_SUPPLIER_ID || "unconfigured";
  return createProvisioningHttpHandlers({
    identity: {
      guardMutation,
      requireActor: () => requireActor(),
      requireWorkspace: async (actor, id, required = "member") => {
        const context = await requireWorkspace(actor as Actor, id, required);
        return {
          workspaceId: context.workspaceId,
          actor: context.actor,
          role: context.role,
        };
      },
      withWorkspaceMutation: (actor, id, required, run) =>
        withWorkspaceMutation(actor as Actor, id, required, (tx, context) =>
          run(tx, {
            workspaceId: context.workspaceId,
            actor: context.actor,
            role: context.role,
          }),
        ),
    },
    purchaseAdmission: atomicPurchaseAdmission(),
    repository: lazyProvisioningRepository(),
    supplier: configuredSupplier(),
    supplierId,
  });
}

export function provisioningIdentityRoute(
  handler: (request: Request) => Promise<Response>,
): (request: Request) => Promise<Response> {
  const wrapped = identityRoute(async (request) => {
    const response = await handler(request);
    const payload = (await response.json()) as {
      data?: unknown;
      error?: { code: string; message: string };
    };
    if (!response.ok && payload.error) {
      const code = payload.error.code as ConstructorParameters<
        typeof IdentityError
      >[0];
      throw new IdentityError(code, payload.error.message, response.status);
    }
    return { value: payload.data, status: response.status };
  });
  return async (request) => {
    const response = await wrapped(request);
    if (!response.ok) return response;
    const payload = (await response.json()) as {
      data?: { value?: unknown; status?: number };
      meta?: { requestId?: string };
    };
    const status = payload.data?.status;
    if (
      typeof status !== "number" ||
      !Number.isInteger(status) ||
      status < 200 ||
      status > 599
    )
      return response;
    return Response.json(
      { data: payload.data?.value, meta: payload.meta },
      { status, headers: response.headers },
    );
  };
}

export async function runProvisioningJobs(request: Request, raw: unknown) {
  const capability = requireServiceCapability(request, "provisioning.jobs.run");
  const { maxJobs, leaseMilliseconds } = parseRunnerRequest(raw);
  const db = getDb();
  const store = createDrizzleProvisioningRunnerStore(db, (job, run) =>
    withServiceWorkspaceMutation(capability, job, "owner", (tx) => run(tx)),
  );
  const workerId = crypto.randomUUID();
  const projectionBudget = Math.min(
    maxJobs,
    Math.max(1, Math.min(5, Math.ceil(maxJobs / 3))),
  );
  const projection = await runCaptureProjectionBatch({
    store: createDrizzleCaptureProjectionStore(db, capability),
    capability,
    workerId,
    maxJobs: projectionBudget,
    leaseMilliseconds,
  });
  const remainingJobs = maxJobs - projection.claimed;
  const ordinary = remainingJobs
    ? await runProvisioningJobBatch({
        store,
        supplier: configuredSupplier(),
        purchasePayment: configuredPurchasePayment(capability),
        workerId,
        maxJobs: remainingJobs,
        leaseMilliseconds,
      })
    : { claimed: 0, completed: 0, unknown: 0, failed: 0 };
  return {
    claimed: projection.claimed + ordinary.claimed,
    completed: projection.completed + ordinary.completed,
    unknown: projection.unknown + ordinary.unknown,
    failed: projection.failed + ordinary.failed,
  };
}

function parseRunnerRequest(raw: unknown): {
  maxJobs: number;
  leaseMilliseconds: number;
} {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Runner controls must be an object.",
    );
  const record = raw as Record<string, unknown>;
  const maxJobs = record.maxJobs ?? 10;
  const leaseMilliseconds = record.leaseMilliseconds ?? 30_000;
  if (
    !Number.isInteger(maxJobs) ||
    (maxJobs as number) < 1 ||
    (maxJobs as number) > 50 ||
    !Number.isInteger(leaseMilliseconds) ||
    (leaseMilliseconds as number) < 5_000 ||
    (leaseMilliseconds as number) > 300_000
  )
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Runner controls are outside allowed bounds.",
    );
  if (
    Object.keys(record).some(
      (key) => !["maxJobs", "leaseMilliseconds"].includes(key),
    )
  )
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Runner controls contain unsupported fields.",
    );
  return {
    maxJobs: maxJobs as number,
    leaseMilliseconds: leaseMilliseconds as number,
  };
}
