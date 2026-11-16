import "server-only";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  graphId,
  INSTAGRAM_READ_MAX_RUNTIME_MS,
  INSTAGRAM_REVIEWED_API_VERSION,
  INSTAGRAM_TOP_MEDIA_MAX_PAGES,
  INSTAGRAM_TOP_MEDIA_PAGE_SIZE,
  type InstagramPublicReceipt,
  type InstagramReadBudget,
  type InstagramUnknown,
  type InstagramUnknownReason,
  instagramContainerSchema,
  instagramMediaIdentitySchema,
  instagramTopMediaPageSchema,
} from "../../application/instagram-public-contract";
import {
  createProviderTransport,
  type ProviderTransport,
  responseJson,
} from "../transport";

const unknown = (reason: InstagramUnknownReason): InstagramUnknown => ({
  kind: "unknown",
  public: false,
  reason,
});
const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
type CapturedBudget = Readonly<
  InstagramReadBudget & {
    entryWallRemainingMs: number;
    monotonicCutoffMs: number;
  }
>;
function captureBudget(budget: InstagramReadBudget): CapturedBudget {
  const deadlineAtMs = budget.deadlineAtMs;
  const signal = budget.signal;
  const entryWallRemainingMs = deadlineAtMs - Date.now();
  const monotonicCutoffMs = performance.now() + entryWallRemainingMs;
  return Object.freeze({
    deadlineAtMs,
    signal,
    entryWallRemainingMs,
    monotonicCutoffMs,
  });
}
function remaining(budget: CapturedBudget) {
  const n = Math.floor(
    Math.min(
      budget.deadlineAtMs - Date.now(),
      budget.monotonicCutoffMs - performance.now(),
    ),
  );
  if (
    !Number.isSafeInteger(budget.deadlineAtMs) ||
    (budget.signal !== undefined && !(budget.signal instanceof AbortSignal)) ||
    !Number.isFinite(budget.monotonicCutoffMs) ||
    budget.entryWallRemainingMs > INSTAGRAM_READ_MAX_RUNTIME_MS
  )
    return "invalid_budget" as const;
  if (budget.signal?.aborted || n <= 0) return "budget_exhausted" as const;
  return n;
}
function validLookup(
  version: string,
  token: string,
  ids: readonly string[],
  budget: CapturedBudget,
) {
  if (version !== INSTAGRAM_REVIEWED_API_VERSION)
    return "unsupported_version" as const;
  if (
    typeof token !== "string" ||
    !/^[A-Za-z0-9._~+/-]+=*$/u.test(token) ||
    token.length > 16_384 ||
    ids.some((id) => !graphId.safeParse(id).success)
  )
    return "invalid_lookup" as const;
  const left = remaining(budget);
  return typeof left === "number" ? null : left;
}
function fixedUrl(version: string, id: string, edge?: string) {
  return new URL(
    `https://graph.facebook.com/${version}/${encodeURIComponent(id)}${edge ? `/${edge}` : ""}`,
  );
}
function rateExhausted(response: Response) {
  const raw = response.headers.get("x-app-usage");
  if (!raw) return false;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return true;
    const usage = value as Record<string, unknown>;
    const fields = ["call_count", "total_cputime", "total_time"].filter(
      (key) => key in usage,
    );
    if (!fields.length) return true;
    return fields.some((key) => {
      const n = usage[key];
      return typeof n !== "number" || !Number.isFinite(n) || n < 0 || n >= 100;
    });
  } catch {
    return true;
  }
}
/** Keeps the legacy shape usable but refuses to manufacture publicness from a
 * permalink. No metadata-only request is useful without the original contract. */
export async function legacyInstagramPublicEvidence(
  _transport: ProviderTransport,
  _input: { version: string; token: string; mediaId: string },
) {
  return { ...unknown("original_public_contract_required"), externalId: null };
}

/** Provider-only prototype: caller must later supply genuine persisted original
 * locators and an approved-use credential through the real runtime authority.
 * This factory never accepts approval booleans, admits work or performs POST. */
export function createInstagramEvidenceReader(fetcher: typeof fetch) {
  async function get(
    url: URL,
    token: string,
    budget: CapturedBudget,
  ): Promise<
    | { problem: InstagramUnknownReason }
    | { raw: unknown; rateExhausted: boolean }
  > {
    const left = remaining(budget);
    if (typeof left !== "number") return { problem: left } as const;
    const transport = createProviderTransport(fetcher, {
      deadlineAtMs: budget.deadlineAtMs,
      callerAbortSignal: budget.signal,
    });
    const response = await transport.request("instagram", {
      url: url.toString(),
      method: "GET",
      token,
      timeoutMs: Math.min(left, 10_000),
    });
    const after = remaining(budget);
    if (typeof after !== "number") return { problem: after } as const;
    if (response.status === 429) return { problem: "rate_limited" } as const;
    if (!response.ok) return { problem: "provider_unavailable" } as const;
    const raw = await responseJson(response);
    const parsedBudget = remaining(budget);
    return typeof parsedBudget === "number"
      ? ({ raw, rateExhausted: rateExhausted(response) } as const)
      : ({ problem: parsedBudget } as const);
  }
  const caught = (budget: CapturedBudget) => {
    const left = remaining(budget);
    return unknown(typeof left === "number" ? "provider_unavailable" : left);
  };
  return Object.freeze({
    async readContainer(raw: {
      version: string;
      token: string;
      containerId: string;
      budget: InstagramReadBudget;
    }) {
      const originalBudget = raw.budget;
      // Own primitives and a new budget object before the first await. Keep the
      // original AbortSignal reference: abort is monotonic; replacing a caller's
      // budget.signal or deadline cannot change this request's authority.
      const input = Object.freeze({
        version: raw.version,
        token: raw.token,
        containerId: raw.containerId,
        budget: captureBudget(originalBudget),
      });
      const invalid = validLookup(
        input.version,
        input.token,
        [input.containerId],
        input.budget,
      );
      if (invalid) return unknown(invalid);
      try {
        const url = fixedUrl(input.version, input.containerId);
        url.searchParams.set("fields", "id,status_code");
        const result = await get(url, input.token, input.budget);
        if ("problem" in result) return unknown(result.problem);
        const parsed = instagramContainerSchema.safeParse(result.raw);
        if (!parsed.success || parsed.data.id !== input.containerId)
          return unknown("container_identity_unavailable");
        const completed = Object.freeze({
          kind: "container" as const,
          public: false as const,
          containerId: parsed.data.id,
          status: parsed.data.status_code,
        });
        const finalBudget = remaining(input.budget);
        return typeof finalBudget === "number"
          ? completed
          : unknown(finalBudget);
      } catch {
        return caught(input.budget);
      }
    },
    async readPublic(raw: {
      version: string;
      token: string;
      originalMediaId: string;
      expectedOwnerId: string;
      approvedHashtagId: string;
      requiredDisclosures: readonly string[];
      budget: InstagramReadBudget;
      maxPages?: number;
    }): Promise<InstagramPublicReceipt | InstagramUnknown> {
      const originalBudget = raw.budget;
      const labels = raw.requiredDisclosures;
      if (
        !Array.isArray(labels) ||
        labels.some((label) => typeof label !== "string")
      )
        return unknown("invalid_lookup");
      // No caller-owned object is frozen or mutated. Every lookup value and
      // required disclosure is copied once, before either provider read.
      const input = Object.freeze({
        version: raw.version,
        token: raw.token,
        originalMediaId: raw.originalMediaId,
        expectedOwnerId: raw.expectedOwnerId,
        approvedHashtagId: raw.approvedHashtagId,
        requiredDisclosures: Object.freeze([...labels]),
        maxPages: raw.maxPages,
        budget: captureBudget(originalBudget),
      });
      const invalid = validLookup(
        input.version,
        input.token,
        [input.originalMediaId, input.expectedOwnerId, input.approvedHashtagId],
        input.budget,
      );
      if (invalid) return unknown(invalid);
      if (
        input.requiredDisclosures.some((label) => label !== "synthetic_media")
      )
        return unknown("unsupported_disclosure");
      const maxPages = input.maxPages ?? INSTAGRAM_TOP_MEDIA_MAX_PAGES;
      if (
        !Number.isSafeInteger(maxPages) ||
        maxPages < 1 ||
        maxPages > INSTAGRAM_TOP_MEDIA_MAX_PAGES
      )
        return unknown("invalid_lookup");
      try {
        // A caller cannot pass its own fabricated identity/public DTO. This
        // exact-media read always precedes the distinct public-only edge.
        const mediaUrl = fixedUrl(input.version, input.originalMediaId);
        mediaUrl.searchParams.set(
          "fields",
          "id,owner,media_type,media_product_type,is_ai_generated",
        );
        const identity = await get(mediaUrl, input.token, input.budget);
        if ("problem" in identity) return unknown(identity.problem);
        const parsed = instagramMediaIdentitySchema.safeParse(identity.raw);
        if (!parsed.success || parsed.data.id !== input.originalMediaId)
          return unknown("media_identity_unavailable");
        const media = parsed.data;
        if (media.owner.id !== input.expectedOwnerId)
          return unknown("media_owner_mismatch");
        if (
          media.media_type !== "VIDEO" ||
          media.media_product_type !== "REELS"
        )
          return unknown("media_product_mismatch");
        if (
          input.requiredDisclosures.includes("synthetic_media") &&
          media.is_ai_generated !== true
        )
          return unknown("required_label_unavailable");
        if (identity.rateExhausted) return unknown("rate_bound_reached");
        const seenPages = new Set<string>();
        let after: string | undefined;
        for (let pageOrdinal = 1; pageOrdinal <= maxPages; pageOrdinal++) {
          const url = fixedUrl(
            input.version,
            input.approvedHashtagId,
            "top_media",
          );
          url.searchParams.set("user_id", input.expectedOwnerId);
          url.searchParams.set("fields", "id");
          url.searchParams.set("limit", String(INSTAGRAM_TOP_MEDIA_PAGE_SIZE));
          if (after) url.searchParams.set("after", after);
          const result = await get(url, input.token, input.budget);
          if ("problem" in result) return unknown(result.problem);
          const page = instagramTopMediaPageSchema.safeParse(result.raw);
          if (!page.success) return unknown("provider_page_unavailable");
          const ids = [
            ...new Set(page.data.data.map((item) => item.id)),
          ].sort();
          const publicPageDigest = digest(ids);
          if (seenPages.has(publicPageDigest)) return unknown("repeated_page");
          seenPages.add(publicPageDigest);
          if (ids.includes(input.originalMediaId)) {
            const completed: InstagramPublicReceipt = Object.freeze({
              kind: "public",
              public: true,
              receipt: Object.freeze({
                protocol: "instagram_hashtag_top_media_public_v1",
                apiVersion: INSTAGRAM_REVIEWED_API_VERSION,
                mediaId: media.id,
                ownerId: media.owner.id,
                hashtagId: input.approvedHashtagId,
                mediaType: "VIDEO",
                mediaProductType: "REELS",
                isAiGenerated: media.is_ai_generated ?? null,
                identityDigest: digest(media),
                publicPageDigest,
                pageOrdinal,
              }),
            });
            const finalBudget = remaining(input.budget);
            return typeof finalBudget === "number"
              ? completed
              : unknown(finalBudget);
          }
          if (!page.data.paging?.next) return unknown("public_match_absent");
          if (result.rateExhausted) return unknown("rate_bound_reached");
          if (pageOrdinal === maxPages) return unknown("page_bound_reached");
          // Provider next URLs can contain credentials. Never follow, log or
          // persist them; only use a bounded cursor on the original fixed edge.
          const next = new URL(page.data.paging.next);
          if (
            next.origin !== url.origin ||
            next.pathname !== url.pathname ||
            next.username ||
            next.password ||
            next.hash
          )
            return unknown("pagination_unavailable");
          after = page.data.paging.cursors?.after;
          if (!after) return unknown("pagination_unavailable");
          // A repeated cursor alone is legal for this documented endpoint;
          // changed page content can still produce a later exact-ID match.
        }
        return unknown("page_bound_reached");
      } catch {
        return caught(input.budget);
      }
    },
  });
}
