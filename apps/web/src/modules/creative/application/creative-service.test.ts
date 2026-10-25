import { describe, expect, it, vi } from "vitest";
import {
  type CreativePrincipal,
  type CreativeRepository,
} from "../domain/contracts";
import { createCreativeService, hashCreativeInput } from "./creative-service";

const tx = { unsafe: vi.fn() };

const principal: CreativePrincipal = {
  actorId: "00000000-0000-4000-8000-000000000001",
  workspaceId: "00000000-0000-4000-8000-000000000002",
  permissions: new Set(["read", "write"]),
};

describe("creative service", () => {
  it("hashes canonical input independent of object key order", () => {
    expect(hashCreativeInput({ b: 2, a: { y: 1, x: 0 } })).toBe(
      hashCreativeInput({ a: { x: 0, y: 1 }, b: 2 }),
    );
  });

  it("clamps list size and passes only the authorized principal to storage", async () => {
    const repository: CreativeRepository = {
      createCreative: vi.fn(),
      updateCreativeTitle: vi.fn(),
      listCreatives: vi.fn().mockResolvedValue([]),
      createVariant: vi.fn(),
    };
    const service = createCreativeService(repository);
    await service.listCreatives(tx, principal, 1000);
    expect(repository.listCreatives).toHaveBeenCalledWith(tx, principal, 100);
  });

  it("does not call storage without permission", async () => {
    const repository: CreativeRepository = {
      createCreative: vi.fn(),
      updateCreativeTitle: vi.fn(),
      listCreatives: vi.fn(),
      createVariant: vi.fn(),
    };
    const service = createCreativeService(repository);
    await expect(
      service.listCreatives(tx, { ...principal, permissions: new Set(["write"]) }, 24),
    ).rejects.toThrow("Creative access is unavailable");
    expect(repository.listCreatives).not.toHaveBeenCalled();
  });
});
