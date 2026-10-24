import { describe, expect, it } from "vitest";
import {
  executeIdempotently,
  type Receipt,
  type ReceiptKey,
  type ReceiptStore,
} from "./idempotency";

class Store implements ReceiptStore<null> {
  value: Receipt | null = null;
  async withWorkspaceFence<T>(
    _workspace: string,
    fn: (tx: null) => Promise<T>,
  ) {
    return fn(null);
  }
  async lockReceiptScope() {}
  async findReceipt(_tx: null, _key: ReceiptKey, now: Date) {
    return this.value && this.value.expiresAt > now ? this.value : null;
  }
  async saveReceipt(_tx: null, receipt: Receipt) {
    this.value = receipt;
  }
}
const key: ReceiptKey = {
  workspaceId: "workspace",
  actorId: "actor",
  operation: "create",
  key: "key-abcdefghijklmnop",
};
describe("idempotency receipt lifecycle", () => {
  it("replays an identical command and rejects changed input", async () => {
    const store = new Store();
    let calls = 0;
    const run = (body: unknown) =>
      executeIdempotently({
        store,
        key,
        body,
        digestKey: "a sufficiently long test-only digest secret",
        execute: async () => ({ result: { id: String(++calls) } }),
        replay: async (_tx, value) => value,
      });
    expect(await run({ name: "A" })).toEqual({ id: "1" });
    expect(await run({ name: "A" })).toEqual({ id: "1" });
    await expect(run({ name: "B" })).rejects.toThrow("idempotency_key_reused");
    expect(calls).toBe(1);
  });
  it("scrubbed receipt denies retries before checking either original or changed body", async () => {
    const store = new Store();
    let calls = 0;
    store.value = {
      ...key,
      digest: null,
      state: "scrubbed",
      result: null,
      expiresAt: new Date(Date.now() + 60_000),
    };
    const run = (body: unknown) =>
      executeIdempotently({
        store,
        key,
        body,
        digestKey: "a sufficiently long test-only digest secret",
        execute: async () => ({ result: { count: ++calls } }),
        replay: async (_tx, value) => value,
      });
    await expect(run({ original: true })).rejects.toThrow(
      "idempotency_receipt_redacted",
    );
    await expect(run({ altered: true })).rejects.toThrow(
      "idempotency_receipt_redacted",
    );
    expect(calls).toBe(0);
  });
});
