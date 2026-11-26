import { afterEach, expect, it, vi } from "vitest";
import { createProviderTransport } from "../transport";
import { instagramPublicEvidence } from "./instagram";
import { createInstagramEvidenceReader } from "./instagram-public-evidence";

const mediaId = "17900000000000001",
  ownerId = "17840000000000001",
  hashtagId = "17870000000000001";
const token = "controlled-facebook-user-token";
const identity = () => ({
  id: mediaId,
  owner: { id: ownerId },
  media_type: "VIDEO",
  media_product_type: "REELS",
  is_ai_generated: true,
});
const original = (extra: Record<string, unknown> = {}) => ({
  version: "v27.0",
  token,
  originalMediaId: mediaId,
  expectedOwnerId: ownerId,
  approvedHashtagId: hashtagId,
  requiredDisclosures: ["synthetic_media"],
  budget: { deadlineAtMs: Date.now() + 20_000 },
  ...extra,
});
type RequestFact = {
  url: URL;
  method: string;
  headers: Headers;
  signal: AbortSignal;
};
function controlled(
  sequence: Array<
    unknown | Response | ((fact: RequestFact) => Promise<Response>)
  >,
) {
  const requests: RequestFact[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const fact = {
      url: new URL(String(input)),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      signal: init?.signal as AbortSignal,
    };
    requests.push(fact);
    expect(fact.url.origin).toBe("https://graph.facebook.com");
    expect(fact.method).toBe("GET");
    expect(fact.headers.get("authorization")).toBe(`Bearer ${token}`);
    expect(fact.url.searchParams.has("access_token")).toBe(false);
    const next = sequence.shift();
    if (next === undefined) throw new Error("unexpected_provider_request");
    return typeof next === "function"
      ? next(fact)
      : next instanceof Response
        ? next
        : Response.json(next);
  };
  return { reader: createInstagramEvidenceReader(fetcher), requests };
}
function page(
  ids: string[],
  after?: string,
  next = `https://graph.facebook.com/v27.0/${hashtagId}/top_media?access_token=private-provider-next-token`,
) {
  return {
    data: ids.map((id) => ({ id })),
    ...(after ? { paging: { cursors: { after }, next } } : {}),
  };
}
afterEach(() => vi.restoreAllMocks());

it("binds exact media owner/VIDEO/REELS/AI label before a genuine fixed public-only edge ID match", async () => {
  const f = controlled([identity(), page([mediaId])]);
  const result = await f.reader.readPublic(original());
  expect(result).toMatchObject({
    kind: "public",
    public: true,
    receipt: {
      protocol: "instagram_hashtag_top_media_public_v1",
      apiVersion: "v27.0",
      mediaId,
      ownerId,
      hashtagId,
      mediaType: "VIDEO",
      mediaProductType: "REELS",
      isAiGenerated: true,
      pageOrdinal: 1,
    },
  });
  expect(f.requests.map((x) => x.url.pathname)).toEqual([
    `/v27.0/${mediaId}`,
    `/v27.0/${hashtagId}/top_media`,
  ]);
  expect(f.requests[0].url.searchParams.get("fields")).toBe(
    "id,owner,media_type,media_product_type,is_ai_generated",
  );
  expect(f.requests[1].url.searchParams.get("fields")).toBe("id");
  expect(f.requests[1].url.searchParams.get("user_id")).toBe(ownerId);
  expect(f.requests[1].url.searchParams.get("limit")).toBe("50");
  expect(JSON.stringify(result)).not.toMatch(/token|permalink|paging|next/iu);
});

it.each([
  ["IN_PROGRESS", false],
  ["FINISHED", false],
  ["PUBLISHED", false],
  ["ERROR", false],
  ["EXPIRED", false],
])(
  "keeps original container status %s distinct and nonpublic",
  async (status, isPublic) => {
    const f = controlled([{ id: "18000000000000001", status_code: status }]);
    expect(
      await f.reader.readContainer({
        version: "v27.0",
        token,
        containerId: "18000000000000001",
        budget: original().budget,
      }),
    ).toEqual({
      kind: "container",
      public: isPublic,
      containerId: "18000000000000001",
      status,
    });
  },
);
it("rejects a status receipt identifying a different original container", async () => {
  const f = controlled([{ id: "18000000000000002", status_code: "PUBLISHED" }]);
  expect(
    await f.reader.readContainer({
      version: "v27.0",
      token,
      containerId: "18000000000000001",
      budget: original().budget,
    }),
  ).toMatchObject({ kind: "unknown", public: false });
});
it.each([
  ["wrong id", { id: "17900000000000002" }, "media_identity_unavailable"],
  [
    "wrong owner",
    { owner: { id: "17840000000000002" } },
    "media_owner_mismatch",
  ],
  ["missing owner", { owner: undefined }, "media_identity_unavailable"],
  [
    "numeric rounded id",
    { id: Number("17900000000000001") },
    "media_identity_unavailable",
  ],
  ["image", { media_type: "IMAGE" }, "media_product_mismatch"],
  ["feed", { media_product_type: "FEED" }, "media_product_mismatch"],
  ["story", { media_product_type: "STORY" }, "media_product_mismatch"],
  [
    "missing label",
    { is_ai_generated: undefined },
    "required_label_unavailable",
  ],
  ["false label", { is_ai_generated: false }, "required_label_unavailable"],
  ["string label", { is_ai_generated: "true" }, "media_identity_unavailable"],
])(
  "keeps %s unknown without making a hashtag request",
  async (_name, change, reason) => {
    const f = controlled([{ ...identity(), ...change }]);
    expect(await f.reader.readPublic(original())).toEqual({
      kind: "unknown",
      public: false,
      reason,
    });
    expect(f.requests).toHaveLength(1);
  },
);
it("does not fabricate false label when no label was required and the provider omits it", async () => {
  const value = identity();
  delete (value as Partial<ReturnType<typeof identity>>).is_ai_generated;
  const f = controlled([value, page([mediaId])]);
  expect(
    await f.reader.readPublic(original({ requiredDisclosures: [] })),
  ).toMatchObject({ kind: "public", receipt: { isAiGenerated: null } });
});
it("a valid own-media permalink alone stays unknown when public-only lookup has no exact ID", async () => {
  const f = controlled([
    { ...identity(), permalink: "https://www.instagram.com/reel/original/" },
    page(["17900000000000002"]),
  ]);
  expect(await f.reader.readPublic(original())).toEqual({
    kind: "unknown",
    public: false,
    reason: "public_match_absent",
  });
});
it("accepts later changed page content even when the provider repeats its documented after cursor", async () => {
  const f = controlled([
    identity(),
    page(["100"], "same-cursor"),
    page(["200"], "same-cursor"),
    page([mediaId]),
  ]);
  expect(await f.reader.readPublic(original())).toMatchObject({
    kind: "public",
    receipt: { pageOrdinal: 3 },
  });
  expect(
    f.requests.slice(2).map((x) => x.url.searchParams.get("after")),
  ).toEqual(["same-cursor", "same-cursor"]);
  expect(
    f.requests.every(
      (x) => !x.url.href.includes("private-provider-next-token"),
    ),
  ).toBe(true);
});
it("stops a repeated page even if the provider changes cursor or reorders IDs", async () => {
  const f = controlled([
    identity(),
    page(["100", "200"], "first"),
    page(["200", "100"], "second"),
  ]);
  expect(await f.reader.readPublic(original())).toEqual({
    kind: "unknown",
    public: false,
    reason: "repeated_page",
  });
  expect(f.requests).toHaveLength(3);
});
it("stops at the page cap without promoting absence to private or a release", async () => {
  const f = controlled([
    identity(),
    page(["100"], "a"),
    page(["200"], "b"),
    page(["300"], "c"),
  ]);
  expect(await f.reader.readPublic(original())).toEqual({
    kind: "unknown",
    public: false,
    reason: "page_bound_reached",
  });
  expect(f.requests).toHaveLength(4);
});
it("rejects more than the documented50 records rather than finding a target outside the bound", async () => {
  const f = controlled([
    identity(),
    page([...Array.from({ length: 50 }, (_, i) => String(i + 1)), mediaId]),
  ]);
  expect(await f.reader.readPublic(original())).toMatchObject({
    kind: "unknown",
    reason: "provider_page_unavailable",
  });
});
it.each(["v21.0", "v26.0", "", "v27.0/../v21.0"])(
  "unsupported version %s makes zero HTTP calls",
  async (version) => {
    const f = controlled([]);
    expect(await f.reader.readPublic(original({ version }))).toMatchObject({
      kind: "unknown",
      reason: "unsupported_version",
    });
    expect(f.requests).toHaveLength(0);
  },
);
it.each([0, 4, Number.NaN, Number.POSITIVE_INFINITY])(
  "invalid page budget %s makes zero HTTP calls",
  async (maxPages) => {
    const f = controlled([]);
    expect(await f.reader.readPublic(original({ maxPages }))).toMatchObject({
      kind: "unknown",
      reason: "invalid_lookup",
    });
    expect(f.requests).toHaveLength(0);
  },
);
it.each([Number.NaN, Number.POSITIVE_INFINITY, Date.now() + 60_000])(
  "invalid original deadline %s makes zero HTTP calls",
  async (deadlineAtMs) => {
    const f = controlled([]);
    expect(
      await f.reader.readPublic(original({ budget: { deadlineAtMs } })),
    ).toMatchObject({ kind: "unknown", reason: "invalid_budget" });
    expect(f.requests).toHaveLength(0);
  },
);
it("expired or already-aborted original budget makes zero HTTP calls", async () => {
  const f = controlled([]),
    controller = new AbortController();
  controller.abort();
  for (const budget of [
    { deadlineAtMs: Date.now() - 1 },
    { deadlineAtMs: Date.now() + 10_000, signal: controller.signal },
  ])
    expect(await f.reader.readPublic(original({ budget }))).toMatchObject({
      kind: "unknown",
      reason: "budget_exhausted",
    });
  expect(f.requests).toHaveLength(0);
});
it("original deadline aborts a blocked identity HTTP call and never starts public lookup", async () => {
  let aborted = false;
  const f = controlled([
    async ({ signal }: RequestFact) =>
      new Promise<Response>((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            reject(new Error("controlled_abort"));
          },
          { once: true },
        );
      }),
  ]);
  const started = Date.now();
  expect(
    await f.reader.readPublic(
      original({ budget: { deadlineAtMs: Date.now() + 30 } }),
    ),
  ).toMatchObject({ kind: "unknown", public: false });
  expect(Date.now() - started).toBeLessThan(150);
  expect(aborted).toBe(true);
  expect(f.requests).toHaveLength(1);
});
it("body read is aborted under the same original deadline", async () => {
  let cancelled = false;
  const f = controlled([
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"id":"179'));
        },
        cancel() {
          cancelled = true;
        },
      }),
      { headers: { "content-type": "application/json" } },
    ),
  ]);
  const started = Date.now();
  expect(
    await f.reader.readPublic(
      original({ budget: { deadlineAtMs: Date.now() + 30 } }),
    ),
  ).toMatchObject({ kind: "unknown", public: false });
  expect(Date.now() - started).toBeLessThan(150);
  await Promise.resolve();
  expect(cancelled).toBe(true);
  expect(f.requests).toHaveLength(1);
});
it("a delayed valid response cannot refresh the original deadline for a second read", async () => {
  const f = controlled([
    async () => {
      await new Promise((r) => setTimeout(r, 50));
      return Response.json(identity());
    },
  ]);
  expect(
    await f.reader.readPublic(
      original({ budget: { deadlineAtMs: Date.now() + 20 } }),
    ),
  ).toMatchObject({ kind: "unknown", public: false });
  expect(f.requests).toHaveLength(1);
});
it("a429 public source is unknown and never blindly retried", async () => {
  const f = controlled([
    identity(),
    new Response(null, { status: 429, headers: { "retry-after": "60" } }),
  ]);
  expect(await f.reader.readPublic(original())).toEqual({
    kind: "unknown",
    public: false,
    reason: "rate_limited",
  });
  expect(f.requests).toHaveLength(2);
});
it("exhausted platform usage prevents another page request", async () => {
  const f = controlled([
    identity(),
    Response.json(page(["100"], "a"), {
      headers: { "x-app-usage": JSON.stringify({ call_count: 100 }) },
    }),
  ]);
  expect(await f.reader.readPublic(original())).toMatchObject({
    kind: "unknown",
    reason: "rate_bound_reached",
  });
  expect(f.requests).toHaveLength(2);
});
it.each(["not-json", "{}", '{"call_count":"100"}'])(
  "invalid present platform usage %s prevents another page",
  async (header) => {
    const f = controlled([
      identity(),
      Response.json(page(["100"], "a"), { headers: { "x-app-usage": header } }),
    ]);
    expect(await f.reader.readPublic(original())).toMatchObject({
      kind: "unknown",
      reason: "rate_bound_reached",
    });
    expect(f.requests).toHaveLength(2);
  },
);
it("a caller abort during a real transport read cancels without starting the public edge", async () => {
  const controller = new AbortController();
  let observedAbort = false;
  const f = controlled([
    async ({ signal }: RequestFact) =>
      new Promise<Response>((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            observedAbort = true;
            reject(new Error("controlled_caller_abort"));
          },
          { once: true },
        );
      }),
  ]);
  const timer = setTimeout(() => controller.abort(), 10);
  try {
    expect(
      await f.reader.readPublic(
        original({
          budget: {
            deadlineAtMs: Date.now() + 1000,
            signal: controller.signal,
          },
        }),
      ),
    ).toMatchObject({ kind: "unknown", public: false });
    expect(observedAbort).toBe(true);
    expect(f.requests).toHaveLength(1);
  } finally {
    clearTimeout(timer);
  }
});
it("rejects a redirected public lookup instead of following an unauthenticated source", async () => {
  const f = controlled([
    identity(),
    new Response(null, {
      status: 302,
      headers: { location: "https://foreign.invalid/public" },
    }),
  ]);
  expect(await f.reader.readPublic(original())).toMatchObject({
    kind: "unknown",
    public: false,
    reason: "provider_unavailable",
  });
  expect(f.requests).toHaveLength(2);
});
it("fixed next-edge reconstruction rejects a foreign next URL without following it", async () => {
  const f = controlled([
    identity(),
    page(["100"], "a", "https://foreign.invalid/steal?access_token=private"),
  ]);
  expect(await f.reader.readPublic(original())).toMatchObject({
    kind: "unknown",
    reason: "pagination_unavailable",
  });
  expect(f.requests).toHaveLength(2);
});
it("unknown required labels block before HTTP rather than pretending representability", async () => {
  const f = controlled([]);
  expect(
    await f.reader.readPublic(
      original({ requiredDisclosures: ["paid_partnership"] }),
    ),
  ).toMatchObject({ kind: "unknown", reason: "unsupported_disclosure" });
  expect(f.requests).toHaveLength(0);
});

it("an authenticated exact id and permalink without owner/product/label/public-only source is unknown", async () => {
  const requests: string[] = [];
  const transport = createProviderTransport(async (input, init) => {
    const url = new URL(String(input));
    requests.push(url.pathname);
    expect(url.origin).toBe("https://graph.facebook.com");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer controlled-user-token",
    );
    return Response.json({
      id: "17900000000000001",
      permalink: "https://www.instagram.com/reel/controlled-original/",
    });
  });
  const result = await instagramPublicEvidence(transport, {
    version: "v27.0",
    token: "controlled-user-token",
    mediaId: "17900000000000001",
  });
  console.info(
    "PERMALINK_ONLY_OBSERVATION",
    JSON.stringify({ requests, kind: result.kind, public: result.public }),
  );
  expect(result).toMatchObject({ kind: "unknown", public: false });
});
