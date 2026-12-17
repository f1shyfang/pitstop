import { afterEach, expect, it, vi } from "vitest";
import { formats } from "@/components/fastlane/data";
import { studioGenerationCapabilities } from "../domain/generation-catalog";
import { brandImageInputRequirement } from "../domain/generation-input-requirements";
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

it("reports each catalog mode once and keeps Wall of Text a disabled static image", async () => {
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
  const modes = capabilities.map(
    (row: { formatKey: string; modeKey: string }) => [
      row.formatKey,
      row.modeKey,
    ],
  );
  const expected = formats.map(({ slug }) => {
    if (slug === "ai?tab=images") return ["ai", "ai:image"];
    if (slug === "ai?tab=videos") return ["ai", "ai:video"];
    if (slug === "slideshow") return [slug, "slideshow"];
    if (slug === "wall-of-text") return [slug, "image"];
    return [slug, "video"];
  });
  expect(expected).toHaveLength(46);
  expect(
    new Set(modes.map((mode: string[]) => JSON.stringify(mode))).size,
  ).toBe(46);
  expect(modes).toEqual(expected);
  for (const row of capabilities) {
    expect(row.available).toBe(false);
    expect(row.reason).toBeTruthy();
    expect(row.options).toEqual([]);
    if (row.formatKey !== "ai") expect(row.models).toEqual([]);
    for (const model of row.models)
      expect(model.operation).toBe(
        row.modeKey === "ai:image" ? "image" : "video",
      );
  }
  expect(query).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it.each([["image"], ["video"], ["image", "video"]] as const)(
  "limits configured %s models to their exact AI modes",
  (...operations) => {
    const models = operations.map((operation) => ({
      id: `configured-${operation}`,
      label: operation,
      operation,
    }));
    const rows = studioGenerationCapabilities(models, true);
    expect(rows.filter((row) => row.available)).toEqual(
      models.map((model) => ({
        formatKey: "ai",
        modeKey: `ai:${model.operation}`,
        available: true,
        models: [model],
        options: [],
      })),
    );
    for (const row of rows.filter((row) => !row.available)) {
      expect(row.models).toEqual([]);
      expect(row.reason).toBeTruthy();
    }
    expect(
      studioGenerationCapabilities(models, false).some((row) => row.available),
    ).toBe(false);
    expect(transport).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  },
);

it("preserves an explicit model source requirement without guessing it from a name", () => {
  const model = {
    id: "configured-contract-id",
    label: "Anything",
    operation: "image" as const,
    inputRequirement: brandImageInputRequirement,
  };
  const items = studioGenerationCapabilities(
    [
      model,
      {
        id: "openai-brand-image",
        label: "Brand reference image",
        operation: "video",
      },
    ],
    true,
  );
  expect(items.find((row) => row.modeKey === "ai:image")?.models).toEqual([
    model,
  ]);
  expect(
    items.find((row) => row.modeKey === "ai:video")?.models[0].inputRequirement,
  ).toBeUndefined();
  expect(items).toHaveLength(46);
});

it("advertises only the two strict draft formats independently of generation or provider readiness", () => {
  for (const configured of [false, true]) {
    const rows = studioGenerationCapabilities([], configured);
    const row = rows.find((value) => value.formatKey === "slideshow");
    expect(row).toMatchObject({
      modeKey: "slideshow",
      available: false,
      models: [],
      options: [],
      draftInput: {
        slideComposition: { version: 1, maxSlides: 50, maxTextLength: 5000 },
      },
    });
    expect(
      rows
        .filter((value) => Object.hasOwn(value, "draftInput"))
        .map((value) => value.formatKey)
        .sort(),
    ).toEqual(["slideshow", "wall-of-text"]);
    expect(
      rows.find((value) => value.formatKey === "wall-of-text"),
    ).toMatchObject({
      modeKey: "image",
      available: false,
      models: [],
      options: [],
      draftInput: {
        staticTextComposition: { version: 1, maxTextLength: 10000 },
      },
    });
    expect(rows).toHaveLength(46);
  }
  expect(transport).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();
});
