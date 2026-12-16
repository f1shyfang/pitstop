import { createHash } from "node:crypto";
import { parseCorpus } from "@repo/datasets/corpus";
import { describe, expect, it, vi } from "vitest";
import {
  databaseCorpusStore,
  reconstructLyraSource,
} from "./database-corpus-store";
import type { Database } from "./db";
import { lyraCorpora } from "./lyra";
import type { ObjectStore } from "./storage";

const source = lyraCorpora(
  "cfd8cd45039d1f5982cb8af0d7569ffc9b12a414",
  [
    {
      company: "lyra",
      post_url: "https://www.linkedin.com/posts/fixture",
      post_text: "A source post",
      source_file: "data/lyra_posts_training.csv",
      row_number: 1,
      source_data: { likes: "4", total_comments: "0" },
    },
  ],
  [],
)[0];
const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => [k, sorted(v)]),
        )
      : value;
const records = parseCorpus(source.text).map((r) => ({
  record: sorted({
    observed: r.observed,
    patterns: r.patterns,
    model_versions: {
      ...r.modelVersions,
      sourcePostId: r.postId,
      sourceRecording: r.sourceRecording,
      sourceReviewState: r.reviewState,
    },
  }),
}));
const sha = createHash("sha256").update(source.text).digest("hex");
const key = `642be554-c513-5799-8c06-50b85f425476/642be554-c513-5799-8c06-50b85f425476/database-source-${sha}.jsonl`;
describe("database-backed archival corpus source", () => {
  it("reconstructs byte-identical JSONL despite JSONB key ordering", () => {
    expect(reconstructLyraSource(records).toString()).toBe(source.text);
  });
  it("serves integrity-checked bytes without writing to the external store", async () => {
    const query = vi.fn(async (sql: string) =>
      sql.includes("SELECT id,sha256")
        ? [
            {
              id: "source",
              sha256: sha,
              bytes: Buffer.byteLength(source.text),
              metadata: { key: source.key },
            },
          ]
        : records,
    );
    const db = { query, transaction: vi.fn() } as unknown as Database;
    const fallback = {
      put: vi.fn(),
      bytes: vi.fn(),
      size: vi.fn(),
      stream: vi.fn(),
      copy: vi.fn(),
      remove: vi.fn(),
      list: vi.fn(async () => []),
    } as ObjectStore;
    const store = databaseCorpusStore(db, fallback);
    expect(Buffer.from(await store.bytes(key)).toString()).toBe(source.text);
    expect(await store.size(key)).toBe(Buffer.byteLength(source.text));
    await expect(store.put(key, Buffer.from("unexpected"))).rejects.toThrow(
      "explicit corpus admission",
    );
    expect(fallback.put).not.toHaveBeenCalled();
    await store.bytes("normal/source");
    expect(fallback.bytes).toHaveBeenCalledWith("normal/source");
  });
});
