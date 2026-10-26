import { afterEach, describe, expect, it, vi } from "vitest";
import type { ServiceCapability } from "@/lib/jobs/service";
import { createPlanningRelayRuntime } from "./relay-runtime";

const envKeys = [
  "PLANNING_RELAY_GATEWAY_URL",
  "PLANNING_RELAY_GATEWAY_TOKEN",
  "PLANNING_RELAY_GATEWAY_MODEL",
  "PLANNING_RELAY_MODEL",
] as const;
const savedEnv = Object.fromEntries(
  envKeys.map((key) => [key, process.env[key]]),
);

afterEach(() => {
  for (const key of envKeys) {
    const value = savedEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.unstubAllGlobals();
});

function configure(model: { gateway?: string; legacy?: string }) {
  process.env.PLANNING_RELAY_GATEWAY_URL = "https://relay.example.test";
  process.env.PLANNING_RELAY_GATEWAY_TOKEN = "synthetic-test-credential";
  if (model.gateway === undefined)
    delete process.env.PLANNING_RELAY_GATEWAY_MODEL;
  else process.env.PLANNING_RELAY_GATEWAY_MODEL = model.gateway;
  if (model.legacy === undefined) delete process.env.PLANNING_RELAY_MODEL;
  else process.env.PLANNING_RELAY_MODEL = model.legacy;
}

async function selectedModel() {
  let body: unknown;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          operationId: "synthetic-operation",
          state: "pending",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }),
  );
  const runtime = createPlanningRelayRuntime({
    purpose: "planning.jobs.run",
  } as ServiceCapability);
  if (!runtime.gateway) return null;
  await runtime.gateway.dispatch({
    requestId: "synthetic-request",
    attemptId: "synthetic-attempt",
    kind: "chat",
    input: {},
    idempotencyKey: "synthetic-idempotency-key",
  });
  return (body as { model?: string }).model ?? null;
}

describe("Planning Relay runtime gateway configuration", () => {
  it("prefers the declared gateway model and retains legacy compatibility", async () => {
    configure({ gateway: "declared-model", legacy: "legacy-model" });
    await expect(selectedModel()).resolves.toBe("declared-model");
  });

  it("falls back to the legacy model when the declared setting is absent", async () => {
    configure({ legacy: "legacy-model" });
    await expect(selectedModel()).resolves.toBe("legacy-model");
  });

  it("keeps an unconfigured model unavailable", async () => {
    configure({});
    await expect(selectedModel()).resolves.toBeNull();
  });
});
