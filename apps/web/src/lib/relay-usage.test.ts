import { DatasetError } from "@repo/datasets";
import { beforeEach, expect, it, vi } from "vitest";
import { relayUsage } from "./relay-usage";

const { service, factory } = vi.hoisted(() => {
  const service = { workspaces: vi.fn(), usage: vi.fn() };
  return { service, factory: vi.fn(() => service) };
});
vi.mock("./dataset-composition", () => ({ datasetService: factory }));
beforeEach(() => {
  vi.clearAllMocks();
  factory.mockImplementation(() => service);
});
it("uses the same first authorized corpus as Guido and no supplied workspace", async () => {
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
