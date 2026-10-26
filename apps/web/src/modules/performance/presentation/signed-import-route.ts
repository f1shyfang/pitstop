import "server-only";
import { createHash } from "node:crypto";
import { IdentityError } from "@/lib/api/errors";
import { identityRoute } from "@/lib/api/route";
import type { AppTx } from "@/lib/db";
import {
  requireServiceCapability,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import type {
  PerformanceActorContext,
  PerformanceSourceImportScope,
} from "../domain/contracts";
import { verifySourceImportSignature } from "../domain/source-import-signature";
import { performanceBillingEntitlement } from "../infrastructure/billing-entitlement";
import {
  type PerformanceEntitlementPort,
  runPerformanceSourceImportInTransaction,
} from "../infrastructure/identity-runtime";

export type PerformanceSourceImportOperation =
  PerformanceSourceImportScope["operation"];
type SourceGrant = Readonly<{
  sourceId: string;
  workspaceId: string;
  initiatorUserId: string;
  tokenNamespaceId: string | null;
  enabled: boolean;
  operations: readonly PerformanceSourceImportOperation[];
  secret: Buffer;
}>;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_BODY_BYTES = 1_048_576;
const MAX_CLOCK_SKEW_MS = 5 * 60_000;
const operationNames = new Set<PerformanceSourceImportOperation>([
  "conversions",
  "touchpoints",
  "adjustments",
]);

function parseGrants(value: string | undefined): Map<string, SourceGrant> {
  if (!value) return new Map();
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "Performance source imports are not configured.",
    );
  }
  if (!Array.isArray(parsed))
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "Performance source imports are not configured.",
    );
  const grants = new Map<string, SourceGrant>();
  for (const raw of parsed) {
    if (!raw || typeof raw !== "object")
      throw new IdentityError(
        "PROVIDER_UNAVAILABLE",
        "Performance source imports are not configured.",
      );
    const item = raw as Record<string, unknown>;
    const sourceId = item.sourceId;
    const workspaceId = item.workspaceId;
    const initiatorUserId = item.initiatorUserId;
    const namespace = item.tokenNamespaceId;
    const enabled = item.enabled;
    const operations = item.operations;
    const secret = item.secret;
    if (
      typeof sourceId !== "string" ||
      !UUID.test(sourceId) ||
      typeof workspaceId !== "string" ||
      !UUID.test(workspaceId) ||
      typeof initiatorUserId !== "string" ||
      initiatorUserId.length < 1 ||
      initiatorUserId.length > 200 ||
      !(
        namespace === null ||
        (typeof namespace === "string" && UUID.test(namespace))
      ) ||
      typeof enabled !== "boolean" ||
      !Array.isArray(operations) ||
      !operations.length ||
      operations.some((operation) => !operationNames.has(operation as never)) ||
      new Set(operations).size !== operations.length ||
      typeof secret !== "string" ||
      !/^[0-9a-f]{64}$/.test(secret) ||
      grants.has(sourceId)
    )
      throw new IdentityError(
        "PROVIDER_UNAVAILABLE",
        "Performance source imports are not configured.",
      );
    grants.set(sourceId, {
      sourceId,
      workspaceId,
      initiatorUserId,
      tokenNamespaceId: namespace as string | null,
      enabled,
      operations: operations as PerformanceSourceImportOperation[],
      secret: Buffer.from(secret, "hex"),
    });
  }
  return grants;
}

async function readBoundedBody(request: Request): Promise<Uint8Array> {
  const declared = request.headers.get("content-length");
  if (
    declared &&
    (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY_BYTES)
  )
    throw new IdentityError("VALIDATION_ERROR", "Request body is too large.");
  if (request.headers.has("content-encoding"))
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Encoded request bodies are not supported.",
    );
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new IdentityError(
          "VALIDATION_ERROR",
          "Request body is too large.",
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function verifyRequest(input: {
  request: Request;
  operation: PerformanceSourceImportOperation;
  workspaceId: string;
  body: Uint8Array;
}): { grant: SourceGrant; scope: PerformanceSourceImportScope } {
  const { request, operation, workspaceId, body } = input;
  const url = new URL(request.url);
  const sourceId = request.headers.get("x-performance-source-id") ?? "";
  const timestamp = request.headers.get("x-performance-timestamp") ?? "";
  const nonce = request.headers.get("x-performance-nonce") ?? "";
  const signature = request.headers.get("x-performance-signature") ?? "";
  const idempotencyKey = request.headers.get("idempotency-key")?.trim() ?? "";
  const grants = parseGrants(process.env.PERFORMANCE_SOURCE_IMPORT_GRANTS);
  const grant = grants.get(sourceId);
  if (
    request.method !== "POST" ||
    url.search ||
    !UUID.test(workspaceId) ||
    !UUID.test(sourceId) ||
    !/^(0|[1-9][0-9]{0,12})$/.test(timestamp) ||
    !/^[A-Za-z0-9_-]{16,128}$/.test(nonce) ||
    !/^[0-9a-f]{64}$/.test(signature) ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,199}$/.test(idempotencyKey) ||
    !/^application\/json(?:\s*;|$)/i.test(
      request.headers.get("content-type") ?? "",
    ) ||
    !grant ||
    grant.workspaceId !== workspaceId ||
    !grant.operations.includes(operation)
  )
    throw new IdentityError(
      "UNAUTHENTICATED",
      "A valid source import grant is required.",
    );
  const sentAt = Number(timestamp);
  if (
    !Number.isSafeInteger(sentAt) ||
    Math.abs(Date.now() - sentAt) > MAX_CLOCK_SKEW_MS
  )
    throw new IdentityError(
      "UNAUTHENTICATED",
      "Source import signature has expired.",
    );
  const requestHash = createHash("sha256").update(body).digest("hex");
  if (
    !verifySourceImportSignature(
      grant.secret,
      {
        sourceId,
        method: request.method,
        pathname: url.pathname,
        timestamp,
        nonce,
        requestHash,
        idempotencyKey,
      },
      signature,
    )
  )
    throw new IdentityError(
      "UNAUTHENTICATED",
      "A valid source import signature is required.",
    );
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(body));
  } catch {
    throw new IdentityError("VALIDATION_ERROR", "Request body must be JSON.");
  }
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("sourceId" in payload) ||
    payload.sourceId !== sourceId
  )
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Body sourceId must match the signed source header.",
    );
  return {
    grant,
    scope: {
      sourceId,
      tokenNamespaceId: grant.tokenNamespaceId,
      operation,
      nonce,
      requestHash,
      idempotencyKey,
    },
  };
}

export function performanceSignedImportRoute(
  handler: (request: Request) => Promise<Response>,
  operation: PerformanceSourceImportOperation,
  entitlement?: PerformanceEntitlementPort,
) {
  const routed = identityRoute(async (request) => {
    const capability = requireServiceCapability(
      request,
      "performance.jobs.run",
    );
    const workspaceId = request.headers.get("x-performance-workspace-id");
    if (!workspaceId)
      throw new IdentityError("NOT_FOUND", "Workspace not found.");
    const body = await readBoundedBody(request);
    const verified = verifyRequest({ request, operation, workspaceId, body });
    if (!verified.grant.enabled)
      throw new IdentityError(
        "PROVIDER_UNAVAILABLE",
        "Performance source imports are disabled.",
      );
    const resolveEntitlement = entitlement ?? performanceBillingEntitlement;
    const scopedRequest = new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body: new Blob([Buffer.from(body)]),
      signal: request.signal,
    });
    return withServiceWorkspaceMutation(
      capability,
      {
        workspaceId: verified.grant.workspaceId,
        initiatorUserId: verified.grant.initiatorUserId,
      },
      "owner",
      async (transaction: AppTx, actor) => {
        const entitlementState = await resolveEntitlement({
          transaction,
          workspaceId: actor.workspaceId,
          userId: actor.initiatorUserId,
          serviceContext: actor,
        });
        if (entitlementState.decision !== "allowed")
          throw new IdentityError(
            "FORBIDDEN",
            "Analytics requires an eligible plan.",
          );
        const context: PerformanceActorContext = {
          actorId: actor.initiatorUserId,
          workspaceId: actor.workspaceId,
          permissions: new Set([
            "performance:read",
            "performance:write",
            "performance:ingest",
          ]),
          analyticsEntitled: entitlementState.decision === "allowed",
          entitlementVersion: entitlementState.policyVersion,
          membershipVersion: 0,
          transaction,
        };
        return runPerformanceSourceImportInTransaction(
          scopedRequest,
          transaction,
          context,
          verified.scope,
          handler,
        );
      },
    );
  });
  return async (
    request: Request,
    route: { params: Promise<{ workspaceId: string }> },
  ) => {
    const { workspaceId } = await route.params;
    const headers = new Headers(request.headers);
    headers.set("x-performance-workspace-id", workspaceId);
    return routed(new Request(request, { headers }));
  };
}
