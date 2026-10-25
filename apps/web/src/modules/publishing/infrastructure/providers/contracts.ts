export type ProviderEvidence = Readonly<{
  kind: "processing" | "inbox_handoff" | "public" | "failed" | "unknown";
  externalId: string | null;
  public: boolean;
  reason: string | null;
}>;

export type UploadChunk = Readonly<{
  start: number;
  endInclusive: number;
  length: number;
  total: number;
  final: boolean;
}>;

export function chunkRange(
  start: number,
  length: number,
  total: number,
): UploadChunk {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(length) ||
    !Number.isSafeInteger(total) ||
    start < 0 ||
    length < 1 ||
    total < 1 ||
    start + length > total
  )
    throw new RangeError("Upload range is outside the file.");
  return {
    start,
    endInclusive: start + length - 1,
    length,
    total,
    final: start + length === total,
  };
}
