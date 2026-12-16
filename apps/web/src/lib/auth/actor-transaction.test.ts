import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import { requireActor } from "./actor";

const state = vi.hoisted(() => ({ auth: vi.fn(), getDb: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: state.auth,
  currentUser: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ getDb: state.getDb }));
function actorTx(userId: string) {
  const result = { limit: vi.fn().mockResolvedValue([{ id: userId }]) };
  const tx = {
    select: vi.fn(() => ({ from: () => ({ where: () => result }) })),
  };
  return { tx: tx as unknown as AppTx, select: tx.select };
}
beforeEach(() => {
  state.auth.mockResolvedValue({
    userId: "actual-clerk-subject",
    sessionId: "actual-clerk-session",
  });
  state.getDb.mockReset();
});
describe("genuine Actor query on caller's original AppTx", () => {
  it("retains Clerk/session identity while resolving the user through the supplied transaction", async () => {
    state.getDb.mockImplementation(() => {
      throw new Error("unbounded_global_database_forbidden");
    });
    const { tx, select } = actorTx("e37e39aa-73d9-48cd-bfe3-a1d53c428ba2");
    const actor = await requireActor({ tx });
    expect(actor).toMatchObject({
      userId: "e37e39aa-73d9-48cd-bfe3-a1d53c428ba2",
      clerkUserId: "actual-clerk-subject",
      sessionId: "actual-clerk-session",
    });
    expect(select).toHaveBeenCalledTimes(1);
    expect(state.getDb).not.toHaveBeenCalled();
  });
  it("does not let a transaction stand in for an actual Clerk session", async () => {
    const { tx, select } = actorTx("e37e39aa-73d9-48cd-bfe3-a1d53c428ba2");
    state.auth.mockResolvedValue({
      userId: "actual-clerk-subject",
      sessionId: null,
    });
    await expect(requireActor({ tx })).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
    });
    expect(select).not.toHaveBeenCalled();
    expect(state.getDb).not.toHaveBeenCalled();
  });
  it("preserves the existing default database path for callers without AppTx", async () => {
    const { tx, select } = actorTx("e37e39aa-73d9-48cd-bfe3-a1d53c428ba2");
    state.getDb.mockReturnValue(tx);
    await expect(requireActor()).resolves.toMatchObject({
      sessionId: "actual-clerk-session",
    });
    expect(state.getDb).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledTimes(1);
  });
});
