// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  WorkspaceCreateRecovery,
  workspaceCreateWithTimeout,
  workspaceNameHash,
} from "./workspace-create-recovery";

const marker = () => ({
  protocol: "identity.workspace-create.v1" as const,
  operationId: crypto.randomUUID(),
  nameHash: "a".repeat(64),
});
beforeEach(() => sessionStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
it("keeps name fingerprints normalized and recovery scoped to actor and session", async () => {
  const a = new WorkspaceCreateRecovery("actor-a", "session-a"),
    b = new WorkspaceCreateRecovery("actor-b", "session-a"),
    c = new WorkspaceCreateRecovery("actor-a", "session-b");
  const frame = a.read(),
    value = marker();
  a.save(value, frame);
  expect(b.read().marker).toBeNull();
  expect(c.read().marker).toBeNull();
  expect(a.read().marker).toEqual(value);
  expect(await workspaceNameHash("  Cafe\u0301  ")).toBe(
    await workspaceNameHash("Café"),
  );
  expect(await workspaceNameHash("Café")).not.toBe(
    await workspaceNameHash("Other"),
  );
  expect(JSON.stringify({ ...sessionStorage })).not.toContain("Café");
});
it.each([
  "{broken",
  JSON.stringify({ ...marker(), extra: true }),
  JSON.stringify({ ...marker(), operationId: "invalid" }),
  JSON.stringify({ ...marker(), acknowledgedWorkspaceId: "invalid" }),
])("keeps malformed marker blocked for explicit review %s", (raw) => {
  const store = new WorkspaceCreateRecovery("actor", "session");
  sessionStorage.setItem(store.key, raw);
  expect(store.read()).toMatchObject({
    marker: null,
    error: expect.stringMatching(/invalid/),
  });
  expect(sessionStorage.getItem(store.key)).toBe(raw);
});
it("never overwrites or removes a newer marker with an older frame", () => {
  const store = new WorkspaceCreateRecovery("actor", "session"),
    old = store.save(marker(), store.read()),
    newer = JSON.stringify(marker());
  sessionStorage.setItem(store.key, newer);
  expect(() => store.save(marker(), old)).toThrow(/Recovery data changed/);
  expect(() => store.clear(old)).toThrow(/Recovery data changed/);
  expect(sessionStorage.getItem(store.key)).toBe(newer);
});
it("retains data when storage removal fails and clears only an explicitly matching frame", () => {
  const store = new WorkspaceCreateRecovery("actor", "session"),
    frame = store.save(marker(), store.read());
  const remove = vi
    .spyOn(Storage.prototype, "removeItem")
    .mockImplementation(() => {
      throw Error("Storage denied");
    });
  expect(() => store.clear(frame)).toThrow("Storage denied");
  expect(store.read().marker).toEqual(frame.marker);
  remove.mockRestore();
  store.clear(frame);
  expect(store.read().marker).toBeNull();
});
it("times out a held create as uncertain, aborts its read and discards its late response", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  let resolve!: (v: string) => void;
  const held = new Promise<string>((done) => {
    resolve = done;
  });
  const outcome = workspaceCreateWithTimeout(() => held, controller).catch(
    (error: unknown) => error,
  );
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await outcome).toMatchObject({
    message: expect.stringMatching(/not confirmed/),
  });
  expect(controller.signal.aborted).toBe(true);
  resolve("Late success");
  await Promise.resolve();
  expect(vi.getTimerCount()).toBe(0);
});
