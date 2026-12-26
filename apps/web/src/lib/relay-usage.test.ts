import { DatasetError } from "@repo/datasets";
import { beforeEach, expect, it, vi } from "vitest";
import { relayUsage, rememberRelayLibrary } from "./relay-usage";

const { service, factory } = vi.hoisted(() => {
  const service = { workspaces: vi.fn(), usage: vi.fn() };
  return { service, factory: vi.fn(() => service) };
});
const cookies = vi.hoisted(() => new Map<string, { value: string }>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => cookies.get(name),
    set: (name: string, value: string) => cookies.set(name, { value }),
  }),
}));
vi.mock("./dataset-composition", () => ({ datasetService: factory }));
beforeEach(() => {
  vi.clearAllMocks();
  cookies.clear();
  factory.mockImplementation(() => service);
  service.usage.mockResolvedValue({ used: 4, limit: 250, remaining: 246 });
});
it("uses the defaults to the first authorized corpus", async () => {
  service.workspaces.mockResolvedValue([
    { id: "no-library" },
    { id: "library", name: "Posts", has_corpus: true },
  ]);
  service.usage.mockResolvedValue({ used: 24, limit: 250, remaining: 226 });
  expect(await relayUsage("owner")).toEqual({
    used: 24,
    limit: 250,
    remaining: 226,
    workspaceName: "Posts",
  });
  expect(service.workspaces).toHaveBeenCalledWith("owner");
  expect(service.usage).toHaveBeenCalledWith("owner", "library");
});
it("has no usage for a user without a library", async () => {
  service.workspaces.mockResolvedValue([]);
  expect(await relayUsage("outsider")).toBeNull();
  expect(service.usage).not.toHaveBeenCalled();
});
it("preserves the original library budget when a newer library sorts first", async () => {
  service.workspaces.mockResolvedValue([
    {
      id: "new",
      name: "LinkedIn",
      has_corpus: true,
      first_corpus_at: "2026-11-04T13:25:00Z",
    },
    {
      id: "original",
      name: "X",
      has_corpus: true,
      first_corpus_at: "2026-10-30T10:08:00Z",
    },
  ]);
  service.usage.mockResolvedValue({ used: 35, limit: 250, remaining: 215 });
  expect(await relayUsage("owner")).toMatchObject({
    workspaceName: "X",
    used: 35,
    remaining: 215,
  });
  expect(service.usage).toHaveBeenCalledWith("owner", "original");
});
it("treats disabled datasets as absent and propagates actual failures", async () => {
  factory.mockImplementation(() => {
    throw new DatasetError("DATASETS_DISABLED", 503, "Disabled");
  });
  expect(await relayUsage("owner")).toBeNull();
  factory.mockImplementation(() => {
    throw new Error("Connection failed");
  });
  await expect(relayUsage("owner")).rejects.toThrow("Connection failed");
});

it("only uses a remembered corpus for the same account with current access", async () => {
  const primary = {
    id: "original",
    name: "X",
    has_corpus: true,
    first_corpus_at: "2026-10-30T00:00:00Z",
  };
  const secondary = {
    id: "secondary",
    name: "LinkedIn",
    has_corpus: true,
    first_corpus_at: "2026-11-06T00:00:00Z",
  };
  service.workspaces.mockResolvedValue([primary, secondary]);
  service.usage.mockResolvedValue({ used: 4, limit: 250, remaining: 246 });
  await rememberRelayLibrary("owner", secondary.id);

  expect(await relayUsage("owner")).toMatchObject({
    workspaceName: "LinkedIn",
  });
  expect(service.usage).toHaveBeenLastCalledWith("owner", secondary.id);
  expect(await relayUsage("other")).toMatchObject({ workspaceName: "X" });
  expect(service.usage).toHaveBeenLastCalledWith("other", primary.id);

  service.workspaces.mockResolvedValue([
    primary,
    { ...secondary, has_corpus: false },
  ]);
  expect(await relayUsage("owner")).toMatchObject({ workspaceName: "X" });
  expect(service.usage).toHaveBeenLastCalledWith("owner", primary.id);

  service.workspaces.mockResolvedValue([primary]);
  expect(await relayUsage("owner")).toMatchObject({ workspaceName: "X" });
  expect(service.usage).toHaveBeenLastCalledWith("owner", primary.id);
});

it("hides the allowance when access is revoked during the usage read", async () => {
  service.workspaces.mockResolvedValue([
    { id: "library", name: "Posts", has_corpus: true },
  ]);
  service.usage.mockRejectedValueOnce(
    new DatasetError("NOT_FOUND", 404, "Revoked"),
  );
  expect(await relayUsage("owner")).toBeNull();
});

it("prefers dated corpora and preserves list order for equal admission times", async () => {
  service.workspaces.mockResolvedValue([
    { id: "missing", name: "Undated", has_corpus: true },
    {
      id: "first",
      name: "First",
      has_corpus: true,
      first_corpus_at: "2026-10-30T00:00:00.001Z",
    },
    {
      id: "tied",
      name: "Tied",
      has_corpus: true,
      first_corpus_at: "2026-10-30T00:00:00.001Z",
    },
  ]);
  expect(await relayUsage("owner")).toMatchObject({ workspaceName: "First" });
  expect(service.usage).toHaveBeenCalledWith("owner", "first");
});

it("keeps millisecond precision when admission times are Dates", async () => {
  service.workspaces.mockResolvedValue([
    {
      id: "later",
      name: "Later",
      has_corpus: true,
      first_corpus_at: new Date("2026-10-30T00:00:00.002Z"),
    },
    {
      id: "earlier",
      name: "Earlier",
      has_corpus: true,
      first_corpus_at: new Date("2026-10-30T00:00:00.001Z"),
    },
  ]);
  expect(await relayUsage("owner")).toMatchObject({ workspaceName: "Earlier" });
});
