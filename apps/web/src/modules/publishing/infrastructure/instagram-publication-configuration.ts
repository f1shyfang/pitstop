import "server-only";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import { instagramOperatorUseManifestSchema } from "../application/instagram-review-contract";

/** Actual operator-reviewed evidence configuration has no default. These
 * references identify prerequisites; parsing is not a provider approval. */
export function instagramReviewedUseConfiguration() {
  const raw = process.env.PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON;
  if (!raw || Buffer.byteLength(raw, "utf8") > 8192) return null;
  try {
    const parsed = instagramOperatorUseManifestSchema.safeParse(
      JSON.parse(raw),
    );
    if (
      !parsed.success ||
      parsed.data.appId !== process.env.META_APP_ID ||
      parsed.data.graphVersion !== process.env.META_GRAPH_VERSION ||
      Date.parse(parsed.data.reviewedAt) > Date.now()
    )
      return null;
    return Object.freeze(parsed.data);
  } catch {
    return null;
  }
}
export async function instagramReviewedUseHashInTransaction(tx: AppTx) {
  const manifest = instagramReviewedUseConfiguration();
  if (!manifest) return null;
  const [row] = await tx.execute(
    sql`SELECT publishing_instagram_use_manifest_hash(${JSON.stringify(manifest)}::jsonb) AS hash`,
  );
  return row ? { manifest, hash: String(row.hash) } : null;
}
