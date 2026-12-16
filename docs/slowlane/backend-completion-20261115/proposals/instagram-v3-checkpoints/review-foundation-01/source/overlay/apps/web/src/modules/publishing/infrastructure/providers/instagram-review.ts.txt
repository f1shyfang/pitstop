import "server-only";
import { z } from "zod";
import {
  INSTAGRAM_REVIEW_MAX_GETS,
  instagramQuotaSchema,
  type InstagramReviewReadResult,
} from "../../application/instagram-review-contract";

const id = z.string().regex(/^[1-9][0-9]{0,63}$/u);
const permission = z.object({
  permission: z.string().min(1).max(256),
  status: z.enum(["granted", "declined", "expired"]),
});
const page = z.object({
  id,
  tasks: z.array(z.string().regex(/^[A-Z][A-Z_]{0,63}$/u)).max(64),
  instagram_business_account: z.object({ id }).optional(),
});
const pages = z.object({
  data: z.array(page).max(50),
  paging: z
    .object({
      cursors: z
        .object({ after: z.string().min(1).max(4096).optional() })
        .optional(),
      next: z.string().url().optional(),
    })
    .optional(),
});
const quotaResponse = z.object({
  data: z
    .array(
      z.object({
        quota_usage: z.number().int().nonnegative().max(9_000_000_000_000_000),
        config: z.object({
          quota_total: z.number().int().positive().max(9_000_000_000_000_000),
          quota_duration: z.literal(86400),
        }),
      }),
    )
    .length(1),
});
/** This is a closed provider parser, not a credential or receipt authority.
 * Only the genuine review factory supplies the fixed-GET transport below. */
export type InstagramReviewGet =
  | Readonly<{ kind: "user" }>
  | Readonly<{ kind: "permissions" }>
  | Readonly<{ kind: "pages"; after?: string }>
  | Readonly<{ kind: "hashtag"; query: string }>
  | Readonly<{ kind: "quota" }>
  | Readonly<{ kind: "tag_access"; hashtagId: string }>;
export type InstagramReviewReadBinding = Readonly<{
  facebookUserId: string;
  professionalAccountId: string;
  pageId: string;
  selectedHashtag: string;
}>;
export function instagramReviewGetUrl(
  operation: InstagramReviewGet,
  professionalSubject: string,
) {
  if (!id.safeParse(professionalSubject).success)
    throw new Error("instagram_review_subject_invalid");
  const base = "https://graph.facebook.com/v27.0/";
  switch (operation.kind) {
    case "user":
      return new URL(`${base}me?fields=id`);
    case "permissions":
      return new URL(`${base}me/permissions`);
    case "pages": {
      const url = new URL(`${base}me/accounts`);
      url.searchParams.set("fields", "id,tasks,instagram_business_account{id}");
      url.searchParams.set("limit", "50");
      if (operation.after !== undefined)
        url.searchParams.set("after", operation.after);
      return url;
    }
    case "quota": {
      const url = new URL(
        `${base}${professionalSubject}/content_publishing_limit`,
      );
      url.searchParams.set("fields", "quota_usage,config");
      return url;
    }
    case "hashtag": {
      if (!/^[A-Za-z0-9_]{1,100}$/u.test(operation.query))
        throw new Error("instagram_review_hashtag_invalid");
      const url = new URL(`${base}ig_hashtag_search`);
      url.searchParams.set("user_id", professionalSubject);
      url.searchParams.set("q", operation.query);
      return url;
    }
    case "tag_access": {
      if (!id.safeParse(operation.hashtagId).success)
        throw new Error("instagram_review_hashtag_id_invalid");
      const url = new URL(`${base}${operation.hashtagId}/top_media`);
      url.searchParams.set("user_id", professionalSubject);
      url.searchParams.set("fields", "id");
      url.searchParams.set("limit", "50");
      return url;
    }
  }
}
export async function observeInstagramReview(
  supplied: InstagramReviewReadBinding,
  get: (operation: InstagramReviewGet) => Promise<unknown>,
): Promise<InstagramReviewReadResult> {
  const binding = Object.freeze({
    facebookUserId: supplied.facebookUserId,
    professionalAccountId: supplied.professionalAccountId,
    pageId: supplied.pageId,
    selectedHashtag: supplied.selectedHashtag,
  });
  if (
    ![
      binding.facebookUserId,
      binding.professionalAccountId,
      binding.pageId,
    ].every((value) => id.safeParse(value).success) ||
    !/^#[A-Za-z0-9_]{1,100}$/u.test(binding.selectedHashtag)
  )
    return { kind: "unavailable", reason: "identity_changed" };
  let count = 0;
  const read = async (operation: InstagramReviewGet) => {
    if (++count > INSTAGRAM_REVIEW_MAX_GETS)
      throw new Error("instagram_review_get_bound");
    return get(Object.freeze(operation));
  };
  try {
    const user = z.object({ id }).safeParse(await read({ kind: "user" }));
    if (!user.success || user.data.id !== binding.facebookUserId)
      return { kind: "unavailable", reason: "identity_changed" };
    const grants = z
      .object({ data: z.array(permission).max(64) })
      .safeParse(await read({ kind: "permissions" }));
    if (!grants.success)
      return { kind: "unavailable", reason: "permissions_missing" };
    const scopes = [
      ...new Set(
        grants.data.data
          .filter((value) => value.status === "granted")
          .map((value) => value.permission),
      ),
    ].sort();
    if (
      ![
        "instagram_basic",
        "instagram_content_publish",
        "pages_show_list",
        "pages_read_engagement",
      ].every((scope) => scopes.includes(scope)) ||
      !scopes.some(
        (scope) => scope === "ads_read" || scope === "ads_management",
      )
    )
      return { kind: "unavailable", reason: "permissions_missing" };
    let found: z.infer<typeof page> | undefined;
    let after: string | undefined;
    for (let n = 0; n < 2; n++) {
      const result = pages.safeParse(
        await read({ kind: "pages", ...(after ? { after } : {}) }),
      );
      if (!result.success)
        return { kind: "unavailable", reason: "page_binding_changed" };
      const matches = result.data.data.filter(
        (value) => value.id === binding.pageId,
      );
      if (matches.length > 1)
        return { kind: "unavailable", reason: "page_binding_changed" };
      found = matches[0];
      if (found || !result.data.paging?.next) break;
      const next = result.data.paging.cursors?.after;
      if (!next || next === after || n === 1)
        return { kind: "unavailable", reason: "page_bound_reached" };
      after = next;
    }
    if (
      !found ||
      found.instagram_business_account?.id !== binding.professionalAccountId ||
      !found.tasks.some(
        (task) => task === "MANAGE" || task === "CREATE_CONTENT",
      )
    )
      return { kind: "unavailable", reason: "page_binding_changed" };
    const quotaRaw = quotaResponse.safeParse(await read({ kind: "quota" }));
    if (!quotaRaw.success)
      return { kind: "unavailable", reason: "quota_unavailable" };
    const quota = instagramQuotaSchema.parse({
      usage: quotaRaw.data.data[0].quota_usage,
      total: quotaRaw.data.data[0].config.quota_total,
      duration: quotaRaw.data.data[0].config.quota_duration,
    });
    if (quota.usage >= quota.total)
      return { kind: "unavailable", reason: "provider_quota_exhausted" };
    const resolved = z
      .object({ data: z.array(z.object({ id })).length(1) })
      .safeParse(
        await read({
          kind: "hashtag",
          query: binding.selectedHashtag.slice(1),
        }),
      );
    if (!resolved.success)
      return { kind: "unavailable", reason: "hashtag_unavailable" };
    const hashtagId = resolved.data.data[0].id;
    const top = z
      .object({ data: z.array(z.object({ id })).max(50) })
      .safeParse(await read({ kind: "tag_access", hashtagId }));
    if (!top.success)
      return { kind: "unavailable", reason: "public_access_unavailable" };
    return {
      kind: "observed",
      facts: Object.freeze({
        facebookUserId: binding.facebookUserId,
        professionalAccountId: binding.professionalAccountId,
        pageId: binding.pageId,
        pageTasks: Object.freeze([...new Set(found.tasks)].sort()),
        grantedScopes: Object.freeze(scopes),
        hashtagId,
        quota: Object.freeze(quota),
        getCount: count,
      }),
    };
  } catch {
    return { kind: "unavailable", reason: "provider_unavailable" };
  }
}
