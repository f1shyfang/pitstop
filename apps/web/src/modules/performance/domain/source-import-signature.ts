import { createHmac, timingSafeEqual } from "node:crypto";

export type SourceImportSignedFields = Readonly<{
  sourceId: string;
  method: string;
  pathname: string;
  timestamp: string;
  nonce: string;
  requestHash: string;
  idempotencyKey: string;
}>;

export function canonicalSourceImportMessage(
  fields: SourceImportSignedFields,
): string {
  return [
    "performance-source-import-v1",
    fields.sourceId,
    fields.method,
    fields.pathname,
    fields.timestamp,
    fields.nonce,
    fields.requestHash,
    fields.idempotencyKey,
  ].join("\n");
}

export function signSourceImport(
  secret: Uint8Array,
  fields: SourceImportSignedFields,
): string {
  return createHmac("sha256", secret)
    .update(canonicalSourceImportMessage(fields))
    .digest("hex");
}

export function verifySourceImportSignature(
  secret: Uint8Array,
  fields: SourceImportSignedFields,
  signatureHex: string,
): boolean {
  if (!/^[0-9a-f]{64}$/.test(signatureHex)) return false;
  const supplied = Buffer.from(signatureHex, "hex");
  const expected = Buffer.from(signSourceImport(secret, fields), "hex");
  return supplied.length === 32 && timingSafeEqual(expected, supplied);
}
