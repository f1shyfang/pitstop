import { createHash } from "node:crypto";
import type { CorpusRecord } from "@repo/datasets/corpus";
import { corpusId } from "./corpus";

export type LyraPost = {
  company: string;
  post_url: string;
  post_text: string;
  source_file: string;
  row_number: number;
  source_data: Record<string, string>;
};
export type LyraComment = {
  company: string;
  post_url: string;
  comment_text: string;
  author_name: string;
  source_data: Record<string, string>;
  sources: Array<{ file: string; row: number }>;
};
const namespace = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
const label = (value?: string) => value?.trim().slice(0, 300) || null;
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

/** Source annotations remain attributed, unverified CSV labels, not model facts. */
export function lyraCorpora(
  commit: string,
  posts: LyraPost[],
  comments: LyraComment[],
) {
  if (!/^[a-f0-9]{40}$/.test(commit))
    throw new Error("Invalid Lyra source commit");
  const parents = new Map(posts.map((post) => [post.post_url, post]));
  if (parents.size !== posts.length) throw new Error("Duplicate Lyra post URL");
  const groups = new Map<string, CorpusRecord[]>();
  const identities = new Set<string>();
  const add = (
    kind: "posts" | "comments",
    post: LyraPost,
    data: Record<string, string>,
    sourceFile: string,
    row: number,
  ) => {
    const isComment = kind === "comments";
    const original = isComment ? data.comment_text : post.post_text;
    if (!original?.trim() || !sourceFile || !Number.isInteger(row) || row < 1)
      throw new Error("Lyra record has no readable text or source location");
    const identity = isComment
      ? sha(
          JSON.stringify(
            Object.fromEntries(
              Object.entries(data).sort(([a], [b]) => a.localeCompare(b)),
            ),
          ),
        )
      : post.post_url;
    const postId = corpusId(namespace, `lyra:${kind}:${identity}`);
    if (identities.has(postId)) throw new Error("Duplicate Lyra observation");
    identities.add(postId);
    const metrics: CorpusRecord["observed"]["metrics"] = [];
    if (!isComment)
      for (const [kind, raw] of [
        ["likes", data.likes],
        ["comments", data.total_comments],
      ] as const) {
        if (raw?.trim() && Number.isFinite(Number(raw)) && Number(raw) >= 0)
          metrics.push({ kind, raw, value: Number(raw), precision: "exact" });
      }
    const source = `https://github.com/f1shyfang/lyra_hackathon/blob/${commit}/${sourceFile}`;
    const body = isComment
      ? `LinkedIn comment on ${post.company}'s post.\nParent post: ${post.post_text.slice(0, 600)}\n\nComment by ${data.author_name || "Unknown author"}:\n${original}`
      : original;
    const patterns: CorpusRecord["patterns"] = {
      hook: null,
      topic: post.company,
      niche: null,
      audience: isComment ? label(data.role_bucket) : null,
      tone: isComment ? label(data.tone) : null,
      narrative: isComment ? label(data.narrative) : null,
      emotion: isComment ? label(data.sentiment) : null,
      cta: null,
      format: isComment ? "LinkedIn comment" : "LinkedIn post",
      persuasion: null,
      explanation: (isComment
        ? `CSV annotations (automated and unverified): sentiment=${data.sentiment || "unknown"}; risk=${data.comment_risk_class || "unknown"}; role=${data.role_bucket || "unknown"}.`
        : `CSV annotations (automated and unverified): risk=${data.risk_level_full || data.risk_level || "unknown"}; class=${data.risk_class_full || data.risk_class || "unknown"}; reasons=${data.risk_reasons_full || data.risk_reasons || "unspecified"}.`
      ).slice(0, 2000),
    };
    const record: CorpusRecord = {
      postId,
      sourceRecording: sourceFile.split("/").at(-1) ?? sourceFile,
      reviewState: "needs_review",
      observed: {
        platform: "linkedin",
        postType: "text",
        platformId: isComment ? null : post.post_url,
        author: label(isComment ? data.author_name : post.company),
        handle: null,
        body: `${body}\n\n${patterns.explanation}`,
        publicationLabel: isComment ? null : label(data.posted_at),
        hashtags: [],
        links: [post.post_url, source],
        metrics,
        mediaType: "unknown",
        completeness: "complete",
        incompleteReasons: [],
        threadComplete: null,
        relationship: isComment
          ? { kind: "reply", visibleTarget: post.post_url }
          : null,
        evidence: [
          {
            frameId: `csv-row-${row}`,
            field: "body",
            confidence: null,
            box: null,
          },
        ],
      },
      patterns,
      modelVersions: {
        datasetCommit: commit,
        sourceKind: kind,
        sourceCSV: sourceFile,
        sourceRow: String(row),
        sourceIdentity: identity.length > 300 ? sha(identity) : identity,
      },
    };
    const key = `${post.company}-${kind}`;
    groups.set(key, [...(groups.get(key) ?? []), record]);
  };
  for (const post of posts)
    add("posts", post, post.source_data, post.source_file, post.row_number);
  for (const comment of comments) {
    const parent = parents.get(comment.post_url);
    const source = comment.sources[0];
    if (!parent || !source || parent.company !== comment.company)
      throw new Error("Orphan Lyra comment");
    add("comments", parent, comment.source_data, source.file, source.row);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([group, records]) => {
      records.sort((a, b) => a.postId.localeCompare(b.postId));
      const chunks: Array<{ key: string; text: string; count: number }> = [];
      for (let start = 0; start < records.length; start += 1000) {
        const chunk = records.slice(start, start + 1000);
        chunks.push({
          key: `lyra-${commit.slice(0, 8)}-${group}-${start / 1000 + 1}`,
          text: chunk.map((record) => JSON.stringify(record)).join("\n"),
          count: chunk.length,
        });
      }
      return chunks;
    });
}
