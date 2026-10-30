import { z } from "zod";
import { unavailable } from "../domain/errors";
import type { ProvisioningPlatform } from "../domain/model";

const supplierResultSchema = z
  .object({
    operationId: z.string().min(1).max(256),
    status: z.enum([
      "accepted",
      "pending",
      "rejected",
      "cancelled",
      "delivered",
      "unknown",
    ]),
    externalReference: z.string().max(256).optional(),
    evidenceRef: z.string().max(256).optional(),
    sourceVersion: z.string().max(128).optional(),
    unitId: z.string().max(160).optional(),
    platform: z.enum(["tiktok", "instagram"]).optional(),
  })
  .strict();

const supplierOfferSchema = z
  .object({
    externalOfferId: z.string().min(1).max(160),
    platform: z.enum(["tiktok", "instagram"]),
    version: z.number().int().positive(),
    attributes: z
      .record(
        z.string(),
        z.union([z.string().max(80), z.number().finite(), z.boolean()]),
      )
      .default({}),
    priceMinor: z.number().int().nonnegative().max(100_000_000),
    currency: z.string().regex(/^[A-Z]{3}$/),
    verifiedAt: z.string().datetime({ offset: true }),
    validUntil: z.string().datetime({ offset: true }),
    sourceEvidenceRef: z.string().min(1).max(256),
    availabilityMode: z.enum(["local", "indicative"]),
    availableCount: z.number().int().nonnegative().max(1_000_000),
  })
  .strict();

export type SupplierResult = z.infer<typeof supplierResultSchema>;

export interface SupplierPort {
  isConfigured(): boolean;
  listOffers(input: {
    platform?: ProvisioningPlatform;
  }): Promise<z.infer<typeof supplierOfferSchema>[]>;
  submitOrder(input: {
    operationId: string;
    workspaceOrderId: string;
    offerId: string;
    offerVersion: number;
    platform: ProvisioningPlatform;
    quotedPriceMinor: number;
    currency: string;
    billingAuthorizationRef: string;
  }): Promise<SupplierResult>;
  cancelOrder(input: {
    operationId: string;
    externalReference: string;
  }): Promise<SupplierResult>;
  lookup(input: {
    operationId: string;
    externalReference?: string;
  }): Promise<SupplierResult>;
}

export type SupplierConfiguration = {
  baseUrl: string;
  apiKey: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
};

export function createHttpSupplierAdapter(
  configuration: SupplierConfiguration,
): SupplierPort {
  const base = parseBaseUrl(configuration.baseUrl);
  if (!configuration.apiKey.trim())
    throw new Error("Supplier API key must not be empty");
  const requestFetch = configuration.fetcher ?? fetch;
  const timeoutMs = configuration.timeoutMs ?? 8_000;

  async function call(
    path: string,
    init: RequestInit,
    operationId = "",
  ): Promise<SupplierResult> {
    let response: Response;
    try {
      response = await requestFetch(new URL(path, base), {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          accept: "application/json",
          authorization: `Bearer ${configuration.apiKey}`,
          ...init.headers,
        },
        cache: "no-store",
      });
    } catch {
      return { operationId, status: "unknown" };
    }
    if (
      response.status === 408 ||
      response.status === 429 ||
      response.status >= 500
    ) {
      return { operationId, status: "unknown" };
    }
    if (!response.ok) {
      throw unavailable(
        "provider_unavailable",
        "The supplier rejected the request",
      );
    }
    let raw: unknown;
    try {
      raw = await response.json();
    } catch {
      throw unavailable(
        "provider_unavailable",
        "The supplier returned an unreadable response",
      );
    }
    const result = supplierResultSchema.safeParse(raw);
    if (!result.success) {
      throw unavailable(
        "provider_unavailable",
        "The supplier response did not match its contract",
      );
    }
    if (operationId && result.data.operationId !== operationId) {
      throw unavailable(
        "provider_unavailable",
        "The supplier response did not match the requested operation",
      );
    }
    return result.data;
  }

  return {
    isConfigured: () => true,
    async listOffers(input) {
      const query = input.platform
        ? `?platform=${encodeURIComponent(input.platform)}`
        : "";
      const response = await requestFetch(
        new URL(`/v1/provisioning/offers${query}`, base),
        {
          method: "GET",
          headers: {
            accept: "application/json",
            authorization: `Bearer ${configuration.apiKey}`,
          },
          cache: "no-store",
          signal: AbortSignal.timeout(timeoutMs),
        },
      ).catch(() => null);
      if (!response?.ok)
        throw unavailable(
          "provider_unavailable",
          "Supplier catalogue is unavailable",
        );
      let raw: unknown;
      try {
        raw = await response.json();
      } catch {
        throw unavailable(
          "provider_unavailable",
          "Supplier catalogue response is unreadable",
        );
      }
      const parsed = z.array(supplierOfferSchema).max(500).safeParse(raw);
      if (!parsed.success)
        throw unavailable(
          "provider_unavailable",
          "Supplier catalogue did not match its contract",
        );
      const now = Date.now();
      const filtered = parsed.data.filter(
        (offer) =>
          Date.parse(offer.verifiedAt) <= now &&
          Date.parse(offer.validUntil) > now,
      );
      if (filtered.length !== parsed.data.length)
        throw unavailable(
          "provider_unavailable",
          "Supplier catalogue contains stale or future offers",
        );
      return filtered;
    },
    submitOrder: (input) =>
      call(
        "/v1/provisioning/orders",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": input.operationId,
          },
          body: JSON.stringify(input),
        },
        input.operationId,
      ),
    cancelOrder: (input) =>
      call(
        `/v1/provisioning/orders/${encodeURIComponent(input.externalReference)}/cancel`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": input.operationId,
          },
          body: JSON.stringify({ operationId: input.operationId }),
        },
        input.operationId,
      ),
    lookup: (input) =>
      call(
        `/v1/provisioning/operations/${encodeURIComponent(input.operationId)}`,
        {
          method: "GET",
          headers: input.externalReference
            ? { "x-supplier-order-reference": input.externalReference }
            : {},
        },
        input.operationId,
      ),
  };
}

export function supplierFromEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): SupplierPort {
  const baseUrl = env.PROVISIONING_SUPPLIER_BASE_URL;
  const apiKey = env.PROVISIONING_SUPPLIER_API_KEY;
  if (!baseUrl || !apiKey) {
    throw unavailable(
      "provider_unavailable",
      "No supplier is configured for provisioning",
    );
  }
  return createHttpSupplierAdapter({ baseUrl, apiKey });
}

function parseBaseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Supplier base URL must be an absolute HTTPS URL");
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (
    (url.protocol !== "https:" && !local) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "Supplier base URL must use HTTPS and must not include credentials, query, or fragment",
    );
  }
  return new URL(url.href.endsWith("/") ? url.href : `${url.href}/`);
}
