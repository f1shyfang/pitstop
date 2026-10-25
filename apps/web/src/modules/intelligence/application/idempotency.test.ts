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
        execute: async () => {
          calls += 1;
          return {
            result: { id: "10000000-0000-4000-8000-000000000001" },
            receiptMetadata: {
              id: "10000000-0000-4000-8000-000000000001",
              version: 1,
              outcome: "created",
            },
          };
        },
        replay: async (_tx, value) => ({ id: String(value.id) }),
        saveSources: async () => {},
      });
    expect(await run({ name: "A" })).toEqual({
      id: "10000000-0000-4000-8000-000000000001",
    });
    expect(await run({ name: "A" })).toEqual({
      id: "10000000-0000-4000-8000-000000000001",
    });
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
        execute: async () => ({
          result: { count: ++calls },
          receiptMetadata: {
            id: "10000000-0000-4000-8000-000000000001",
            version: 1,
          },
        }),
        replay: async (_tx, value) => ({ count: Number(value.count) }),
        saveSources: async () => {},
      });
    await expect(run({ original: true })).rejects.toThrow(
      "idempotency_receipt_redacted",
    );
    await expect(run({ altered: true })).rejects.toThrow(
      "idempotency_receipt_redacted",
    );
    expect(calls).toBe(0);
  });
  it("rejects nested audience receipt content beyond stable IDs and versions", async () => {
    const store = new Store();
    await expect(
      executeIdempotently({
        store,
        key,
        body: { replace: true },
        digestKey: "a sufficiently long test-only digest secret",
        execute: async () => ({
          result: null,
          receiptMetadata: {
            setVersion: 2,
            audiences: [
              {
                id: "10000000-0000-4000-8000-000000000001",
                version: 1,
                name: "source content must not be persisted",
              },
            ],
          },
        }),
        replay: async () => null,
        saveSources: async () => {},
      }),
    ).rejects.toThrow("unsafe_receipt_metadata");
    expect(store.value).toBeNull();
  });
});
