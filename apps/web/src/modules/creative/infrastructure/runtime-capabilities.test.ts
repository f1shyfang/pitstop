import { afterEach, expect, it, vi } from "vitest";
import { formats } from "@/components/fastlane/data";
import { getCreativeRuntime } from "./runtime";

const { query, transport } = vi.hoisted(() => ({
  query: vi.fn(() => {
    throw new Error("Capability reads must not query the test database");
  }),
  transport: vi.fn(() => {
    throw new Error("Capability reads must not contact a provider");
  }),
}));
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
vi.mock("./shared-identity", () => ({
  sharedCreativeIdentity: {
    withWorkspaceRead: async (
      _request: Request,
      run: (principal: unknown, tx: unknown) => Promise<unknown>,
    ) =>
      run(
        {
          workspaceId: "checked-workspace",
          actorId: "checked-member",
          permissions: new Set(["read"]),
        },
        {},
      ),
  },
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("reports the default composition's disabled Wall of Text capability as a static image", async () => {
  // Actual default composition and mounted capability handler; Identity and
  // database access are controlled boundary seams. No adapter executes I/O.
  vi.stubEnv(
    "DATABASE_URL",
    "postgres://unused.invalid/test_capability_metadata",
  );
  vi.stubEnv("INTERNAL_JOB_TOKEN", "");
  vi.stubGlobal("fetch", transport);
  const runtime = getCreativeRuntime();
  if (!runtime) throw new Error("Default Creative composition is unavailable");
  const response = await runtime.generation.GETCapabilities(
    new Request("https://slowlane.invalid/api/creative/capabilities"),
  );
  expect(response.status).toBe(200);
  const capabilities = (await response.json()).data.capabilities;
  expect(
    capabilities.filter(
      (item: { formatKey: string }) => item.formatKey === "wall-of-text",
    ),
  ).toEqual([
    expect.objectContaining({
      formatKey: "wall-of-text",
      modeKey: "image",
      available: false,
      reason:
        "Wall of Text static image composition is unavailable. You can save an image draft; generation is not enabled.",
    }),
  ]);
  expect(query).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it.each([false, true])(
  "publishes each catalog mode once and only its own usable models with runner=%s",
  async (runner) => {
    vi.stubEnv(
      "DATABASE_URL",
      "postgres://unused.invalid/test_capability_metadata",
    );
    vi.stubEnv(
      "INTERNAL_JOB_TOKEN",
      runner ? "controlled-capability-runner".repeat(2) : "",
    );
    vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
    vi.stubEnv("OPENAI_API_KEY", "controlled-metadata-only");
    vi.stubEnv("CREATIVE_OPENAI_MANUAL_UNCERTAINTY_RECONCILIATION", "enabled");
    vi.stubEnv("REPLICATE_API_TOKEN", "controlled-metadata-only");
    vi.stubEnv("CREATIVE_REPLICATE_VIDEO_VERSION", "a".repeat(64));
    vi.stubEnv(
      "CREATIVE_REPLICATE_VIDEO_OPTION_KEYS",
      "durationSeconds,language,aspect_ratio,privateFlag",
    );
    vi.stubEnv(
      "CREATIVE_REPLICATE_MANUAL_UNCERTAINTY_RECONCILIATION",
      "enabled",
    );
    vi.stubGlobal("fetch", transport);
    vi.resetModules();
    const runtime = (await import("./runtime")).getCreativeRuntime();
    if (!runtime) throw new Error("Missing controlled Creative runtime");
    const response = await runtime.generation.GETCapabilities(
      new Request("https://slowlane.invalid/api/creative/capabilities"),
    );
    expect(response.status).toBe(200);
    const capabilities = (await response.json()).data.capabilities;
    // 46 catalog links. Custom is one link with two saved-media modes.
    expect(capabilities).toHaveLength(47);
    const keys = capabilities.map(
      (entry: { formatKey: string; modeKey: string }) =>
        `${entry.formatKey}/${entry.modeKey}`,
    );
    expect(new Set(keys).size).toBe(47);
    expect(formats).toHaveLength(46);
    const specialModes = [
      "ai/ai:image",
      "ai/ai:video",
      "custom/image",
      "custom/video",
      "slideshow/slideshow",
      "wall-of-text/image",
    ];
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
        ...specialModes,
        ...videoModes.map(({ slug }) => `${slug}/video`),
      ].sort(),
    );
    for (const entry of capabilities) {
      if (runner && entry.formatKey === "ai") {
        const image = entry.modeKey === "ai:image";
        expect(entry).toMatchObject({
          available: true,
          models: [
            {
              id: image ? "openai-brand-image" : "replicate-video",
              operation: image ? "image" : "video",
            },
          ],
          options: image ? [] : ["language", "durationSeconds"],
        });
        expect(entry).not.toHaveProperty("reason");
        continue;
      }
      expect(entry).toMatchObject({
        available: false,
        models: [],
        options: [],
        reason: expect.stringMatching(/\S/),
      });
    }
    expect(transport).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  },
);
