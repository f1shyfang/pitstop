import { describe, expect, it } from "vitest";
import {
  canonicalSourceImportMessage,
  signSourceImport,
  verifySourceImportSignature,
} from "./source-import-signature";

const secret = Buffer.from("11".repeat(32), "hex");
const fields = {
  sourceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  method: "POST",
  pathname:
    "/api/workspaces/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/performance/conversions/import",
  timestamp: "1792958400000",
  nonce: "A0123456789abcdef_ABCDEF",
  requestHash: "ab".repeat(32),
  idempotencyKey: "conversion-import-0001",
};

describe("signed source import messages", () => {
  it("binds source, method, exact path, timestamp, nonce, body and idempotency key", () => {
    const message = canonicalSourceImportMessage(fields);
    const signature = signSourceImport(secret, fields);
    expect(message.split("\n")).toEqual([
      "performance-source-import-v1",
      fields.sourceId,
      fields.method,
      fields.pathname,
      fields.timestamp,
      fields.nonce,
      fields.requestHash,
      fields.idempotencyKey,
    ]);
    expect(verifySourceImportSignature(secret, fields, signature)).toBe(true);
    for (const changed of [
      { ...fields, pathname: `${fields.pathname}/` },
      { ...fields, sourceId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" },
      { ...fields, nonce: `${fields.nonce}x` },
      { ...fields, requestHash: "cd".repeat(32) },
      { ...fields, idempotencyKey: "conversion-import-0002" },
    ])
      expect(verifySourceImportSignature(secret, changed, signature)).toBe(
        false,
      );
    expect(verifySourceImportSignature(secret, fields, "00".repeat(31))).toBe(
      false,
    );
  });
});
