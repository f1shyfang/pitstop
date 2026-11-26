import { parseCorpus } from "@repo/datasets/corpus";
import { describe, expect, it } from "vitest";
import { type LyraPost, lyraCorpora } from "./lyra";

const commit = "cfd8cd45039d1f5982cb8af0d7569ffc9b12a414";
const post: LyraPost = {
  company: "lyra",
  post_url: "https://www.linkedin.com/posts/lyra-123",
  post_text: "A hiring announcement with burnout concerns in the replies.",
  source_file: "data/lyra_posts_training.csv",
  row_number: 1,
  source_data: {
    likes: "12",
    total_comments: "1.0",
    posted_at: "2025-12-17 22:44:41",
    risk_level_full: "High",
    risk_class_full: "Burnout",
  },
};
const comment = {
  company: "lyra",
  post_url: post.post_url,
  comment_text: "What about workload?",
  author_name: "Reader",
  source_data: {
    comment_text: "What about workload?",
    author_name: "Reader",
    sentiment: "negative",
    tone: "critical",
    role_bucket: "engineer",
  },
  sources: [{ file: "data/lyra_comments_enriched_full.csv", row: 2 }],
};
describe("Lyra corpus conversion", () => {
  it("keeps posts and comments distinct, cited, and attributed to their source", () => {
    const corpora = lyraCorpora(commit, [post], [comment]);
    const records = corpora.flatMap((c) => parseCorpus(c.text));
    expect(records).toHaveLength(2);
    const reply = records.find((r) => r.observed.relationship);
    expect(reply?.observed).toMatchObject({
      platform: "linkedin",
      author: "Reader",
      relationship: { kind: "reply", visibleTarget: post.post_url },
    });
    expect(reply?.observed.body).toContain(
      "Comment by Reader:\nWhat about workload?",
    );
    expect(reply?.modelVersions).toMatchObject({
      sourceCSV: comment.sources[0].file,
      sourceRow: "2",
      datasetCommit: commit,
      sourceKind: "comments",
    });
    expect(reply?.patterns.explanation).toContain("unverified");
    expect(
      records.find((r) => !r.observed.relationship)?.observed.metrics,
    ).toEqual([
      { kind: "likes", raw: "12", value: 12, precision: "exact" },
      { kind: "comments", raw: "1.0", value: 1, precision: "exact" },
    ]);
    expect(lyraCorpora(commit, [post], [comment])).toEqual(corpora);
  });
  it("rejects orphaned comments and duplicate source rows", () => {
    expect(() =>
      lyraCorpora(commit, [post], [{ ...comment, post_url: "missing" }]),
    ).toThrow("Orphan");
    expect(() => lyraCorpora(commit, [post], [comment, comment])).toThrow(
      "Duplicate",
    );
  });
});
