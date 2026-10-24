import { IntelligenceError } from "../domain/errors";
import { requestDigest } from "./commands";

export type ReceiptKey = {
  workspaceId: string;
  actorId: string;
  operation: string;
  key: string;
};
export type Receipt = ReceiptKey & {
  digest: string | null;
  state: "committed" | "scrubbed";
  result: Record<string, unknown> | null;
  expiresAt: Date;
};
export interface ReceiptStore<Tx> {
  /** Must take Identity's workspace lock first, then intelligence workspace_state. */
  withWorkspaceFence<T>(
    workspaceId: string,
    fn: (tx: Tx) => Promise<T>,
  ): Promise<T>;
  lockReceiptScope(tx: Tx, key: ReceiptKey): Promise<void>;
  findReceipt(tx: Tx, key: ReceiptKey, now: Date): Promise<Receipt | null>;
  saveReceipt(tx: Tx, receipt: Receipt): Promise<void>;
}

/** Mutations and receipts commit together; a scrubbed key always fails closed before digest checks. */
export async function executeIdempotently<Tx, T>(args: {
  store: ReceiptStore<Tx>;
  key: ReceiptKey;
  body: unknown;
  digestKey?: string;
  execute(tx: Tx): Promise<{ result: T; receiptSources?: string[] }>;
  replay(tx: Tx, result: Record<string, unknown>): Promise<T>;
  saveSources?(
    tx: Tx,
    receiptKey: ReceiptKey,
    sources: string[],
  ): Promise<void>;
  now?: Date;
}): Promise<T> {
  const now = args.now ?? new Date();
  const digest = args.digestKey
    ? requestDigest(args.body, args.digestKey)
    : null;
  if (!digest)
    throw new IntelligenceError(
      "unavailable",
      "idempotency_digest_key_unavailable",
    );
  if (!/^[\x21-\x7e]{16,128}$/u.test(args.key.key))
    throw new IntelligenceError("validation", "invalid_idempotency_key");
  return args.store.withWorkspaceFence(args.key.workspaceId, async (tx) => {
    await args.store.lockReceiptScope(tx, args.key);
    const old = await args.store.findReceipt(tx, args.key, now);
    if (old?.state === "scrubbed")
      throw new IntelligenceError("conflict", "idempotency_receipt_redacted");
    if (old) {
      if (old.digest !== digest || !old.result)
        throw new IntelligenceError("conflict", "idempotency_key_reused");
      return args.replay(tx, old.result);
    }
    const { result, receiptSources = [] } = await args.execute(tx);
    const resultObject =
      result && typeof result === "object"
        ? (result as Record<string, unknown>)
        : { value: result };
    await args.store.saveReceipt(tx, {
      ...args.key,
      digest,
      state: "committed",
      result: resultObject,
      expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
    });
    if (receiptSources.length)
      await args.saveSources?.(tx, args.key, receiptSources);
    return result;
  });
}
