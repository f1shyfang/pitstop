import { createHash } from "node:crypto";
import { observationSchema, patternSchema } from "@repo/datasets";
import { parseCorpus } from "@repo/datasets/corpus";
import type { Database, Row } from "./db";
import type { ObjectStore } from "./storage";

const isDatabaseSource = (key: string) =>
  /^[a-f0-9-]{36}\/[a-f0-9-]{36}\/database-source-[a-f0-9]{64}\.jsonl$/.test(
    key,
  );

export function reconstructLyraSource(rows: Row[]) {
  const records = rows
    .map((row) => {
      const record = row.record as Row,
        versions = record.model_versions as Record<string, string>;
      return {
        postId: versions.sourcePostId,
        sourceRecording: versions.sourceRecording,
        reviewState: versions.sourceReviewState,
        observed: observationSchema.parse(record.observed),
        patterns: patternSchema.parse(record.patterns),
        modelVersions: {
          datasetCommit: versions.datasetCommit,
          sourceKind: versions.sourceKind,
          sourceCSV: versions.sourceCSV,
          sourceRow: versions.sourceRow,
          sourceIdentity: versions.sourceIdentity,
        },
      };
    })
    .sort((a, b) => a.postId.localeCompare(b.postId));
  const text = records.map((record) => JSON.stringify(record)).join("\n");
  parseCorpus(text);
  return Buffer.from(text, "utf8");
}

/** Server-only source reader; normal authorization remains in DatasetService. */
export function databaseCorpusStore(
  db: Database,
  fallback: ObjectStore,
): ObjectStore {
  const bytes = async (key: string) => {
    if (!isDatabaseSource(key)) return fallback.bytes(key);
    const [source] = await db.query(
      "SELECT id,sha256,metadata,bytes FROM dataset_recordings WHERE object_key=$1 AND deleted_at IS NULL AND metadata->>'sourceStorage'='database'",
      [key],
    );
    if (!source) throw new Error("Database corpus source is unavailable");
    const data = reconstructLyraSource(
      await db.query(
        "SELECT record FROM lyra_import.corpus_rows WHERE corpus_key=$1",
        [(source.metadata as Row).key],
      ),
    );
    if (
      data.byteLength !== Number(source.bytes) ||
      createHash("sha256").update(data).digest("hex") !== source.sha256
    )
      throw new Error("Database corpus source integrity check failed");
    return data;
  };
  return {
    ...fallback,
    async put(key, data, type) {
      if (isDatabaseSource(key))
        throw new Error("Database sources require explicit corpus admission");
      return fallback.put(key, data, type);
    },
    bytes,
    size: async (key) =>
      isDatabaseSource(key)
        ? (await bytes(key)).byteLength
        : fallback.size(key),
    async stream(key, range) {
      if (!isDatabaseSource(key)) return fallback.stream(key, range);
      const data = await bytes(key);
      return new ReadableStream({
        start(controller) {
          controller.enqueue(
            range ? data.slice(range.start, range.end + 1) : data,
          );
          controller.close();
        },
      });
    },
    async copy(from, to) {
      if (isDatabaseSource(from) || isDatabaseSource(to))
        throw new Error("Immutable database sources cannot be copied");
      return fallback.copy(from, to);
    },
    async remove(key) {
      if (!isDatabaseSource(key)) return fallback.remove(key);
      throw new Error(
        "Archival corpus removal requires an administrator purge",
      );
    },
    async list(prefix) {
      const rows = await db.query(
        "SELECT object_key,created_at FROM dataset_recordings WHERE left(object_key,length($1::text))=$1 AND metadata->>'sourceStorage'='database'",
        [prefix],
      );
      return [
        ...(await fallback.list(prefix)),
        ...rows.map((row) => ({
          key: String(row.object_key),
          modifiedAt: new Date(String(row.created_at)),
        })),
      ];
    },
  };
}
