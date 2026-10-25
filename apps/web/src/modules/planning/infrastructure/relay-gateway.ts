import "server-only";

export type RelayRequestKind = "chat" | "angle_suggestion";
export type RelayGatewayConfig = {
  endpoint: string;
  credential: string;
  model: string;
  timeoutMs?: number;
};
export type RelayDispatchInput = {
  requestId: string;
  attemptId: string;
  kind: RelayRequestKind;
  input: unknown;
  idempotencyKey: string;
};
export type RelayOperation = {
  operationId: string;
  adapterId?: string;
  modelId?: string;
  state: "pending" | "completed" | "confirmed_no_execution" | "unknown";
  output?: unknown;
  billableDelivery?: { reference: string; units: number };
  evidence?: string;
};
export type RelayExecutionEvidence = "confirmed_no_execution" | "unknown";

export class RelayGatewayError extends Error {
  constructor(
    message: string,
    readonly evidence: RelayExecutionEvidence,
    readonly statusCode?: number,
  ) {
    super(message);
    this.name = "RelayGatewayError";
  }
}

export interface RelayGateway {
  dispatch(input: RelayDispatchInput): Promise<RelayOperation>;
  reconcile(operationId: string): Promise<RelayOperation>;
}

export function createRelayGateway(
  config: RelayGatewayConfig | undefined,
  fetcher: typeof fetch = fetch,
): RelayGateway | null {
  if (!config) return null;
  const settings = config;
  let endpoint: URL;
  try {
    endpoint = new URL(settings.endpoint);
  } catch {
    throw new Error("Relay gateway endpoint must be an HTTPS URL.");
  }
  const loopbackTest =
    process.env.NODE_ENV === "test" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname);
  if (
    endpoint.toString().length > 2048 ||
    endpoint.username ||
    endpoint.password ||
    endpoint.hash ||
    (endpoint.protocol !== "https:" && !loopbackTest)
  )
    throw new Error("Relay gateway endpoint must be HTTPS.");
  if (
    !settings.credential.trim() ||
    settings.credential.length > 4096 ||
    !settings.model.trim() ||
    settings.model.length > 120
  ) {
    throw new Error("Relay gateway credential and model are required.");
  }
  const base = endpoint.toString().replace(/\/$/u, "");
  const timeoutMs = Math.max(
    1_000,
    Math.min(settings.timeoutMs ?? 60_000, 120_000),
  );

  async function request(
    path: string,
    init: RequestInit,
    evidence: RelayExecutionEvidence,
  ): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetcher(`${base}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          authorization: `Bearer ${settings.credential}`,
          accept: "application/json",
          ...init.headers,
        },
      });
      const raw = await response.text();
      if (!response.ok) {
        throw new RelayGatewayError(
          "Relay gateway returned an unsuccessful response.",
          evidence,
          response.status,
        );
      }
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        throw new RelayGatewayError(
          "Relay gateway returned malformed JSON.",
          evidence,
          response.status,
        );
      }
    } catch (error) {
      if (error instanceof RelayGatewayError) throw error;
      // A transport failure after dispatch cannot establish that the remote call did not execute.
      throw new RelayGatewayError(
        error instanceof Error && error.name === "AbortError"
          ? "Relay gateway timed out."
          : "Relay gateway connection was lost.",
        evidence,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async dispatch(input) {
      const body = await request(
        "/v1/relay/requests",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": input.idempotencyKey,
          },
          body: JSON.stringify({
            requestId: input.requestId,
            attemptId: input.attemptId,
            kind: input.kind,
            model: settings.model,
            input: input.input,
          }),
        },
        "unknown",
      );
      return {
        ...parseOperation(body),
        adapterId: "http-json",
        modelId: settings.model,
      };
    },
    async reconcile(operationId) {
      const body = await request(
        `/v1/relay/requests/${encodeURIComponent(operationId)}`,
        { method: "GET" },
        "unknown",
      );
      return {
        ...parseOperation(body),
        adapterId: "http-json",
        modelId: settings.model,
      };
    },
  };
}

function parseOperation(value: unknown): RelayOperation {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new RelayGatewayError(
      "Relay gateway response did not match the contract.",
      "unknown",
    );
  }
  const item = value as Record<string, unknown>;
  if (
    typeof item.operationId !== "string" ||
    !item.operationId ||
    !["pending", "completed", "confirmed_no_execution", "unknown"].includes(
      String(item.state),
    )
  )
    throw new RelayGatewayError(
      "Relay gateway response did not match the contract.",
      "unknown",
    );
  if (item.state === "completed") {
    const delivery = item.billableDelivery as
      | Record<string, unknown>
      | undefined;
    if (
      !delivery ||
      typeof delivery.reference !== "string" ||
      !delivery.reference ||
      typeof delivery.units !== "number" ||
      !Number.isFinite(delivery.units) ||
      delivery.units < 0
    )
      throw new RelayGatewayError(
        "Relay gateway omitted billable delivery evidence.",
        "unknown",
      );
    if (!Object.hasOwn(item, "output"))
      throw new RelayGatewayError(
        "Relay gateway omitted its output.",
        "unknown",
      );
    return {
      operationId: item.operationId,
      state: "completed",
      output: item.output,
      billableDelivery: {
        reference: delivery.reference,
        units: delivery.units,
      },
    };
  }
  return {
    operationId: item.operationId,
    state: item.state as RelayOperation["state"],
    ...(typeof item.evidence === "string"
      ? { evidence: item.evidence.slice(0, 500) }
      : {}),
  };
}
