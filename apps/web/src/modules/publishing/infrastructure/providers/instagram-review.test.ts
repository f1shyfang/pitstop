import { describe, expect, it } from "vitest";
import {
  type InstagramReviewGet,
  instagramReviewGetUrl,
  observeInstagramReview,
} from "./instagram-review";

const binding = {
  facebookUserId: "101",
  professionalAccountId: "303",
  pageId: "202",
  selectedHashtag: "#Campaign",
};
const permissions = [
  "instagram_basic",
  "instagram_content_publish",
  "pages_show_list",
  "pages_read_engagement",
  "ads_read",
];
function responses(op: InstagramReviewGet): unknown {
  switch (op.kind) {
    case "user":
      return { id: "101" };
    case "permissions":
      return {
        data: permissions.map((permission) => ({
          permission,
          status: "granted",
        })),
      };
    case "pages":
      return {
        data: [
          {
            id: "202",
            tasks: ["CREATE_CONTENT"],
            instagram_business_account: { id: "303" },
          },
        ],
      };
    case "quota":
      return {
        data: [
          {
            quota_usage: 52,
            config: { quota_total: 100, quota_duration: 86400 },
          },
        ],
      };
    case "hashtag":
      return { data: [{ id: "404" }] };
    case "tag_access":
      return { data: [] };
  }
}
describe("fixed original Instagram review GET plan", () => {
  it("reads actual dynamic provider quota and never invents publicness from an empty access probe", async () => {
    const seen: InstagramReviewGet[] = [];
    const result = await observeInstagramReview(binding, async (op) => {
      seen.push(op);
      return responses(op);
    });
    expect(result).toMatchObject({
      kind: "observed",
      facts: {
        quota: { usage: 52, total: 100, duration: 86400 },
        getCount: 6,
        hashtagId: "404",
      },
    });
    expect(result).not.toHaveProperty("public");
    expect(seen.map((v) => v.kind)).toEqual([
      "user",
      "permissions",
      "pages",
      "quota",
      "hashtag",
      "tag_access",
    ]);
    const url = instagramReviewGetUrl({ kind: "quota" }, "303");
    expect(url.origin).toBe("https://graph.facebook.com");
    expect(url.pathname).toBe("/v27.0/303/content_publishing_limit");
    expect(url.searchParams.get("fields")).toBe("quota_usage,config");
    expect(url.searchParams.has("since")).toBe(false);
    expect(url.searchParams.has("access_token")).toBe(false);
  });
  it.each([
    {},
    { data: [] },
    { data: [{ quota_usage: 0 }] },
    {
      data: [
        { quota_usage: 0, config: { quota_total: 100, quota_duration: 60 } },
      ],
    },
    {
      data: [
        {
          quota_usage: -1,
          config: { quota_total: 100, quota_duration: 86400 },
        },
      ],
    },
    {
      data: [
        { quota_usage: 0, config: { quota_total: 0, quota_duration: 86400 } },
      ],
    },
    {
      data: [
        { quota_usage: 0, config: { quota_total: 100, quota_duration: 86400 } },
        { quota_usage: 0, config: { quota_total: 100, quota_duration: 86400 } },
      ],
    },
  ])("fails closed on unavailable or ambiguous quota %#", async (raw) => {
    const seen: string[] = [];
    expect(
      await observeInstagramReview(binding, async (op) => {
        seen.push(op.kind);
        return op.kind === "quota" ? raw : responses(op);
      }),
    ).toEqual({ kind: "unavailable", reason: "quota_unavailable" });
    expect(seen).not.toContain("hashtag");
  });
  it("stops at provider quota even though local lifetime allowance is independent", async () => {
    expect(
      await observeInstagramReview(binding, async (op) =>
        op.kind === "quota"
          ? {
              data: [
                {
                  quota_usage: 100,
                  config: { quota_total: 100, quota_duration: 86400 },
                },
              ],
            }
          : responses(op),
      ),
    ).toEqual({ kind: "unavailable", reason: "provider_quota_exhausted" });
  });
  it("uses at most two Page pages and seven fixed GETs without following returned URLs", async () => {
    const seen: InstagramReviewGet[] = [];
    const result = await observeInstagramReview(binding, async (op) => {
      seen.push(op);
      return op.kind === "pages" && !op.after
        ? {
            data: [],
            paging: {
              next: "https://foreign.invalid/secret",
              cursors: { after: "opaque" },
            },
          }
        : responses(op);
    });
    expect(result).toMatchObject({ kind: "observed", facts: { getCount: 7 } });
    expect(seen.filter((op) => op.kind === "pages")).toEqual([
      { kind: "pages" },
      { kind: "pages", after: "opaque" },
    ]);
    const url = instagramReviewGetUrl(
      { kind: "pages", after: "opaque" },
      "303",
    );
    expect(url.pathname).toBe("/v27.0/me/accounts");
  });
  it("copies actual original lookup bindings before the first provider await", async () => {
    const supplied = { ...binding };
    const result = await observeInstagramReview(supplied, async (op) => {
      if (op.kind === "user") {
        supplied.pageId = "999";
        supplied.selectedHashtag = "#Other";
      }
      if (op.kind === "hashtag") expect(op.query).toBe("Campaign");
      return responses(op);
    });
    expect(result).toMatchObject({
      kind: "observed",
      facts: { pageId: "202" },
    });
  });
  it.each(["user", "permissions", "pages"] as const)(
    "rejects wrong current original prerequisites from %s",
    async (kind) => {
      const raw =
        kind === "user"
          ? { id: "999" }
          : kind === "permissions"
            ? { data: [] }
            : {
                data: [
                  {
                    id: "202",
                    tasks: [],
                    instagram_business_account: { id: "303" },
                  },
                ],
              };
      expect(
        await observeInstagramReview(binding, async (op) =>
          op.kind === kind ? raw : responses(op),
        ),
      ).toMatchObject({ kind: "unavailable" });
    },
  );
});
