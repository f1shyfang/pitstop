import { afterEach, expect, it, vi } from "vitest";
import { formats } from "@/components/fastlane/data";
import {
  createGenerationService,
  type GenerationRepository,
} from "../application/generation-jobs";
import type { CreativeTransaction } from "../domain/contracts";
import { validateGenerationFormatInput } from "../domain/format-input";
import type { StudioCapability as CapabilityRow } from "../domain/studio-catalog";
import { resolveRenderEntry } from "./render/registry";
import { studioRuntimeCapabilities } from "./runtime";

const workspaceId = "10000000-0000-4000-8000-000000000001";
const imageAssetId = "10000000-0000-4000-8000-000000000003";
const quoteId = "40000000-0000-4000-8000-000000000001";
const origin = `https://slowlane.invalid/api/workspaces/${workspaceId}/creative`;
const capabilitiesUrl = `${origin}/capabilities`;
const quotesUrl = `${origin}/quotes`;
const jobsUrl = `${origin}/jobs`;

const { query, transport, identity } = vi.hoisted(() => {
  const query = vi.fn(() => {
    throw new Error("Capability reads must not query the test database");
  });
  const transport = vi.fn(() => {
    throw new Error("Capability reads must not contact a provider");
  });
  const principal = {
    workspaceId: "10000000-0000-4000-8000-000000000001",
    actorId: "10000000-0000-4000-8000-000000000002",
    permissions: new Set(["read", "write", "generate"]),
  };
  type Run = (principal: unknown, tx: unknown) => Promise<unknown>;
  const identity = {
    guardMutation: vi.fn(),
    withWorkspaceRead: vi.fn(async (_request: Request, run: Run) =>
      run(principal, {}),
    ),
    withWorkspaceMutation: vi.fn(
      async (_request: Request, _required: "member" | "owner", run: Run) =>
        run(principal, {}),
    ),
  };
  return { query, transport, identity };
});
vi.mock("@/lib/db", () => ({
  getDb: () => ({ execute: query, transaction: query }),
}));
// Capability metadata must not probe media or storage.
vi.mock("./media/configured-media-probe", () => ({
  createConfiguredMediaProbe: () => ({ probe: transport }),
}));
vi.mock("./media/r2-private-storage", () => ({
  createR2PrivateMediaStorageFromEnv: () => ({ read: transport }),
}));
vi.mock("./media/r2-generated-output-storage", () => ({
  createR2GeneratedOutputStorageFromEnv: () => ({ put: transport }),
}));
vi.mock("./shared-identity", () => ({ sharedCreativeIdentity: identity }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.clearAllMocks();
});

/** Every provider credential and the runner token are absent. */
function stubMissingAdapters() {
  vi.stubEnv(
    "DATABASE_URL",
    "postgres://unused.invalid/test_capability_metadata",
  );
  vi.stubEnv("INTERNAL_JOB_TOKEN", "");
  vi.stubEnv("INTERNAL_JOB_SCOPES", "");
  vi.stubEnv("OPENAI_API_KEY", "");
  vi.stubEnv("CREATIVE_OPENAI_MANUAL_UNCERTAINTY_RECONCILIATION", "");
  vi.stubEnv("REPLICATE_API_TOKEN", "");
  vi.stubEnv("CREATIVE_REPLICATE_VIDEO_VERSION", "");
  vi.stubEnv("CREATIVE_REPLICATE_VIDEO_OPTION_KEYS", "");
  vi.stubEnv("CREATIVE_REPLICATE_MANUAL_UNCERTAINTY_RECONCILIATION", "");
  vi.stubGlobal("fetch", transport);
}

function stubConfiguredProviders(runner: boolean) {
  stubMissingAdapters();
  vi.stubEnv("OPENAI_API_KEY", "controlled-metadata-only");
  vi.stubEnv("CREATIVE_OPENAI_MANUAL_UNCERTAINTY_RECONCILIATION", "enabled");
  vi.stubEnv("REPLICATE_API_TOKEN", "controlled-metadata-only");
  vi.stubEnv("CREATIVE_REPLICATE_VIDEO_VERSION", "a".repeat(64));
  vi.stubEnv(
    "CREATIVE_REPLICATE_VIDEO_OPTION_KEYS",
    "durationSeconds,language,aspect_ratio,privateFlag",
  );
  vi.stubEnv("CREATIVE_REPLICATE_MANUAL_UNCERTAINTY_RECONCILIATION", "enabled");
  if (!runner) return;
  vi.stubEnv("INTERNAL_JOB_TOKEN", "controlled-capability-runner".repeat(2));
  vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
}

/** The real default composition; Identity and database are boundary seams. */
async function creativeRuntime() {
  vi.resetModules();
  const { getCreativeRuntime } = await import("./runtime");
  const runtime = getCreativeRuntime();
  if (!runtime) throw new Error("Default Creative composition is unavailable");
  return runtime;
}

type Runtime = Awaited<ReturnType<typeof creativeRuntime>>;

async function readCapabilities(runtime: Runtime) {
  const response = await runtime.generation.GETCapabilities(
    new Request(capabilitiesUrl),
  );
  expect(response.status).toBe(200);
  const payload = (await response.json()) as {
    data: { capabilities: CapabilityRow[] };
    meta: { requestId: string };
  };
  expect(payload.meta.requestId).toEqual(expect.any(String));
  return payload.data.capabilities;
}

function jsonRequest(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

const still = {
  formatKey: "wall-of-text",
  modeKey: "image",
  available: false,
  reason:
    "Wall of Text static image composition is unavailable. You can save an image draft; generation is not enabled.",
  models: [],
  options: [],
};

it("serves one exact row per draft mode without promotion", async () => {
  stubMissingAdapters();
  const runtime = await creativeRuntime();
  const capabilities = await readCapabilities(runtime);

  // 46 catalog links. Custom is one link with two saved-media modes.
  expect(formats).toHaveLength(46);
  expect(capabilities).toHaveLength(47);
  const keys = capabilities.map(
    ({ formatKey, modeKey }) => `${formatKey}/${modeKey}`,
  );
  expect(new Set(keys).size).toBe(47);
  const videoModes = formats.filter(
    ({ slug }) =>
      ![
        "ai?tab=images",
        "ai?tab=videos",
        "custom",
        "slideshow",
        "wall-of-text",
      ].includes(slug),
  );
  expect(videoModes).toHaveLength(41);
  expect(keys.sort()).toEqual(
    [
      "ai/ai:image",
      "ai/ai:video",
      "custom/image",
      "custom/video",
      "slideshow/slideshow",
      "wall-of-text/image",
      ...videoModes.map(({ slug }) => `${slug}/video`),
    ].sort(),
  );

  // Every registry format is advertised under the exact mode it pins.
  for (const row of capabilities) {
    const entry = resolveRenderEntry(row.formatKey);
    if (!entry) continue;
    expect(row.modeKey).toBe(entry.modeKey);
  }

  // A mode that cannot run carries its own reason and no lists.
  for (const row of capabilities) {
    expect(row).toMatchObject({ available: false, models: [], options: [] });
    expect(row.reason).toEqual(expect.stringMatching(/\S/));
  }
  expect(
    capabilities.filter(({ formatKey }) => formatKey === "wall-of-text"),
  ).toEqual([still]);
  expect(query).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it.each([false, true])("reads back with runner=%s", async (runner) => {
  stubConfiguredProviders(runner);
  const runtime = await creativeRuntime();
  const capabilities = await readCapabilities(runtime);
  expect(capabilities).toHaveLength(47);

  for (const row of capabilities) {
    if (row.formatKey !== "ai") {
      // A configured provider never makes a catalog composition runnable.
      expect(row).toMatchObject({
        available: false,
        models: [],
        options: [],
        reason: expect.stringMatching(/\S/),
      });
      continue;
    }
    const image = row.modeKey === "ai:image";
    if (!runner) {
      expect(row).toMatchObject({ available: false, models: [], options: [] });
      continue;
    }
    expect(row).toMatchObject({
      available: true,
      models: [
        {
          id: image ? "openai-brand-image" : "replicate-video",
          operation: image ? "image" : "video",
        },
      ],
      options: image ? [] : ["language", "durationSeconds"],
    });
    expect(row).not.toHaveProperty("reason");
  }
  expect(
    capabilities
      .filter((row) => row.available)
      .map(({ formatKey, modeKey }) => `${formatKey}/${modeKey}`),
  ).toEqual(runner ? ["ai/ai:image", "ai/ai:video"] : []);
  expect(query).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

const card = {
  formatKey: "wall-of-text",
  modeKey: "image",
  operation: "image",
  prompt: "Bold card",
} as const;

it("accepts a still card without AI or video options and rejects aliases", () => {
  expect(validateGenerationFormatInput(card)).toMatchObject({
    ok: true,
    value: card,
  });
  for (const change of [
    { modeKey: "video", operation: "video" as const },
    { modeKey: "ai:image" },
    { operation: "video" as const },
    { formatKey: "wall-of-text " },
    { formatKey: "cutting-fruit" },
    { options: { durationSeconds: 15 } },
    { options: { aspectRatio: "1:1" } },
  ]) {
    expect(validateGenerationFormatInput({ ...card, ...change }).ok).toBe(
      false,
    );
  }
});

function bindings() {
  const candidate = {
    ...still,
    available: true,
    reason: undefined,
    models: [
      { id: "card", label: "Static card", operation: "image" as const },
      { id: "clip", label: "Clip", operation: "video" as const },
    ],
    options: ["durationSeconds"],
  };
  return {
    capabilities: {
      list: vi.fn(async (): Promise<CapabilityRow[]> => [candidate]),
      resolve: vi.fn(async () => ({ enabled: true, version: "card-v1" })),
    },
    renders: { prepare: vi.fn() },
    providerFor: vi.fn(),
    billing: {
      reserveForApproval: vi.fn(),
      quote: vi.fn(),
      reserve: vi.fn(),
      capture: vi.fn(),
      release: vi.fn(),
      lookup: vi.fn(),
    },
    fundingQuotes: { quote: vi.fn() },
    outputAdmission: {
      prepareInTransaction: vi.fn(),
      holdInTransaction: vi.fn(),
    },
    terminalSettlement: {
      assertHeld: vi.fn(),
      capture: vi.fn(),
      release: vi.fn(),
    },
  };
}

const request = { ...card, workspaceId, model: "card" };
it("uses the exact registered mode and model for both readback and quoting", async () => {
  const input = bindings();
  const port = studioRuntimeCapabilities(input);
  expect((await port.list()).filter((row) => row.available)).toEqual([
    {
      formatKey: card.formatKey,
      modeKey: card.modeKey,
      available: true,
      models: [{ id: "card", label: "Static card", operation: "image" }],
      options: [],
    },
  ]);
  expect(await port.resolve(request)).toEqual({
    enabled: true,
    version: "card-v1",
  });
  for (const change of [
    { model: "clip" },
    { modeKey: "video" as const },
    { formatKey: "cutting-fruit" },
    { operation: "video" as const },
  ])
    expect((await port.resolve({ ...request, ...change })).enabled).toBe(false);
  expect(input.capabilities.resolve).toHaveBeenCalledOnce();
  expect(input.renders.prepare).not.toHaveBeenCalled();
  expect(input.fundingQuotes.quote).not.toHaveBeenCalled();
});

it("does not authorize a quote when the version check fails after readback", async () => {
  const input = bindings();
  const port = studioRuntimeCapabilities(input);
  input.capabilities.resolve
    .mockRejectedValueOnce(new Error("adapter offline"))
    .mockResolvedValueOnce({ enabled: true, version: "unavailable" })
    .mockResolvedValueOnce({ enabled: false, version: "v1" });
  for (let i = 0; i < 3; i++)
    expect((await port.resolve(request)).enabled).toBe(false);
});

it("fails closed on missing adapters, disabled funding and metadata errors", async () => {
  const input = bindings();
  for (const change of [
    { renders: undefined },
    { fundingQuotes: undefined },
    { billing: { ...input.billing, reserveForApproval: undefined } },
    { terminalSettlement: undefined },
    { outputAdmission: undefined },
    {
      capabilities: {
        ...input.capabilities,
        list: vi.fn().mockRejectedValue(new Error("metadata unavailable")),
      },
    },
    {
      capabilities: {
        ...input.capabilities,
        list: async () => [
          {
            ...still,
            available: false,
            models: [
              { id: "card", label: "Static card", operation: "image" as const },
            ],
          },
        ],
      },
    },
  ]) {
    const port = studioRuntimeCapabilities({ ...input, ...change });
    expect(
      (await port.list()).find((row) => row.formatKey === card.formatKey),
    ).toEqual(still);
    expect((await port.resolve(request)).enabled).toBe(false);
  }
  expect(input.capabilities.resolve).not.toHaveBeenCalled();
});

it("refuses a static quote with its saved-image fallback", async () => {
  stubConfiguredProviders(true);
  const runtime = await creativeRuntime();
  const response = await runtime.generation.POSTQuote(
    jsonRequest(quotesUrl, {
      operation: "image",
      formatKey: "wall-of-text",
      modeKey: "image",
      model: "openai-brand-image",
      prompt: "Bold card",
    }),
  );
  expect(response.status).toBe(503);
  expect((await response.json()).error).toMatchObject({
    code: "PROVIDER_UNAVAILABLE",
    message: still.reason,
  });
  expect(query).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it("names the exact catalogue reason for a composition", async () => {
  stubMissingAdapters();
  const runtime = await creativeRuntime();
  const response = await runtime.generation.POSTQuote(
    jsonRequest(quotesUrl, {
      operation: "video",
      formatKey: "slideshow",
      modeKey: "slideshow",
      model: "replicate-video",
      prompt: "First slide\nSecond slide",
      media: [{ assetId: imageAssetId, version: 1 }],
    }),
  );
  expect(response.status).toBe(503);
  expect((await response.json()).error).toMatchObject({
    code: "PROVIDER_UNAVAILABLE",
    message:
      "Slideshow rendering is unavailable. You can save an ordered image draft.",
  });
  expect(query).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it.each([
  [
    "image",
    "ai:image",
    "openai-brand-image",
    "Image generation is not configured for this workspace.",
  ],
  [
    "video",
    "ai:video",
    "replicate-video",
    "Video generation is not configured for this workspace.",
  ],
] as const)(
  "withholds the %s generator without its adapter",
  async (operation, modeKey, model, reason) => {
    stubMissingAdapters();
    const runtime = await creativeRuntime();
    const response = await runtime.generation.POSTQuote(
      jsonRequest(quotesUrl, {
        operation,
        formatKey: "ai",
        modeKey,
        model,
        prompt: "A paper kite over the sea",
      }),
    );
    expect(response.status).toBe(503);
    expect((await response.json()).error).toMatchObject({
      code: "PROVIDER_UNAVAILABLE",
      message: reason,
    });
    expect(query).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  },
);

it("requires explicit quote approval before a job is queued", async () => {
  stubMissingAdapters();
  const runtime = await creativeRuntime();
  const bodies = [
    {},
    { quoteId },
    { quoteId, approved: false },
    { quoteId, approved: "true" },
    { quoteId: "not-a-quote", approved: true },
  ];
  for (const body of bodies) {
    const response = await runtime.generation.POSTJob(
      jsonRequest(jobsUrl, body, {
        "Idempotency-Key": "approval-boundary-0001",
      }),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "Explicit quote approval is required.",
    });
  }
  expect(identity.guardMutation).toHaveBeenCalledTimes(bodies.length);
  expect(identity.withWorkspaceMutation).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();
});

it("refuses an approval without a funding transaction", async () => {
  stubMissingAdapters();
  const runtime = await creativeRuntime();
  const response = await runtime.generation.POSTJob(
    jsonRequest(
      jobsUrl,
      { quoteId, approved: true },
      { "Idempotency-Key": "approval-funding-0001" },
    ),
  );
  expect(response.status).toBe(503);
  expect((await response.json()).error).toMatchObject({
    code: "PROVIDER_UNAVAILABLE",
    message: "Approval requires the current Identity workspace transaction.",
  });
  expect(identity.withWorkspaceMutation).toHaveBeenCalledOnce();
  expect(query).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it("does not enqueue an approved static quote when Billing denies funding", async () => {
  const actorId = "10000000-0000-4000-8000-000000000002";
  const input = bindings();
  input.billing.reserveForApproval.mockRejectedValue(
    new Error("insufficient credits"),
  );
  const consumeQuoteAndEnqueue = vi.fn();
  const service = createGenerationService({
    repository: {
      getQuoteForApproval: async () => ({
        operation: card.operation,
        snapshot: card,
        inputHash: "a".repeat(64),
        capabilityVersion: "card-v1",
        billingQuoteId: quoteId,
        expiresAt: new Date("2026-02-01"),
      }),
      consumeQuoteAndEnqueue,
    } as unknown as GenerationRepository,
    now: () => new Date("2026-01-01"),
    access: { resolveAndAuthorize: vi.fn(), revalidateBeforeDispatch: vi.fn() },
    capabilities: studioRuntimeCapabilities(input),
    billing: input.billing,
  });
  await expect(
    service.approve({
      tx: {
        appTx: {},
        workspaceContext: { workspaceId, actor: { userId: actorId } },
      } as unknown as CreativeTransaction,
      actorId,
      workspaceId,
      quoteId,
      approved: true,
      idempotencyKey: "denied-static-approval",
    }),
  ).rejects.toThrow("insufficient credits");
  expect(input.billing.reserveForApproval).toHaveBeenCalledOnce();
  expect(consumeQuoteAndEnqueue).not.toHaveBeenCalled();
});
