import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseDatasetJsonl } from "./dataset-jsonl-replay";

const row = () => ({
  schemaVersion: 1,
  postId: randomUUID(),
  revisionId: randomUUID(),
  workspaceId: randomUUID(),
  platform: "x",
  postType: "text",
  platformId: null,
  author: "Writer",
  handle: "@writer",
  body: "Start small. Share one useful idea every day.",
  publicationLabel: null,
  hashtags: [],
  links: [],
  metrics: [],
  mediaType: "none",
  completeness: "complete",
  incompleteReasons: [],
  threadComplete: null,
  relationship: null,
  evidence: [{ frameId: "f0", field: "body", confidence: null, box: null }],
  creativePatterns: {
    hook: null,
    topic: "writing",
    niche: null,
    audience: null,
    tone: null,
    narrative: null,
    emotion: null,
    cta: null,
    format: null,
    persuasion: null,
    explanation: "A small daily habit.",
  },
  provenance: [{ recording_id: randomUUID() }],
});
describe("dataset export replay input", () => {
  it("validates exported observations without importing workspace, approval or storage authority", () => {
    const first = row(),
      second = row();
    const records = parseDatasetJsonl(
      `\uFEFF${JSON.stringify(first)}\r\n\r\n${JSON.stringify(second)}\r\n`,
    );
    expect(records).toHaveLength(2);
    expect(records[0].originalPostId).toBe(first.postId);
    expect(records[0].observed.body).toBe(first.body);
    expect(records[0]).not.toHaveProperty("workspaceId");
    expect(records[0]).not.toHaveProperty("provenance");
    expect(records[0]).not.toHaveProperty("state");
  });
  it("accepts the committed extraction-review shape while keeping review authority out of the input", () => {
    const flat = row();
    const {
      schemaVersion: _schema,
      postId,
      revisionId: _revision,
      workspaceId: _workspace,
      creativePatterns,
      provenance: _provenance,
      ...observed
    } = flat;
    const records = parseDatasetJsonl(
      JSON.stringify({
        postId,
        sourceRecording: "X_posts_only.mp4",
        reviewState: "needs_review",
        observed,
        patterns: creativePatterns,
        modelVersions: {},
      }),
    );
    expect(records[0]).toMatchObject({
      originalPostId: postId,
      originalRevisionId: null,
      observed: { body: flat.body },
    });
    expect(records[0]).not.toHaveProperty("reviewState");
    expect(() =>
      parseDatasetJsonl(
        JSON.stringify({
          postId,
          sourceRecording: "other.mp4",
          reviewState: "needs_review",
          observed,
          patterns: creativePatterns,
        }),
      ),
    ).toThrow("line 1");
  });
  it("identifies malformed lines and rejects unsupported, duplicate or partial records", () => {
    const first = row();
    expect(() => parseDatasetJsonl(`${JSON.stringify(first)}\n{`)).toThrow(
      "line 2",
    );
    expect(() =>
      parseDatasetJsonl(JSON.stringify({ ...first, schemaVersion: 2 })),
    ).toThrow("line 1");
    expect(() =>
      parseDatasetJsonl(JSON.stringify({ ...first, platform: "linkedin" })),
    ).toThrow("line 1");
    expect(() =>
      parseDatasetJsonl(JSON.stringify({ ...first, completeness: "partial" })),
    ).toThrow("line 1");
    expect(() =>
      parseDatasetJsonl(`${JSON.stringify(first)}\n${JSON.stringify(first)}`),
    ).toThrow("line 2");
    expect(() => parseDatasetJsonl("\n")).toThrow("no records");
  });
  it("bounds fixture size and record count before ingestion", () => {
    expect(() => parseDatasetJsonl("x".repeat(8 * 1024 * 1024 + 1))).toThrow(
      "8 MiB",
    );
    expect(() =>
      parseDatasetJsonl(
        Array.from({ length: 1001 }, () => JSON.stringify(row())).join("\n"),
      ),
    ).toThrow("1000 posts");
  });
});
