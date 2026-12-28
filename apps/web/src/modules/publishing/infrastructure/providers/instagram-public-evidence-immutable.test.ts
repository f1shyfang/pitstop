import { performance } from "node:perf_hooks";
import { afterEach, expect, it, vi } from "vitest";
import { createInstagramEvidenceReader } from "./instagram-public-evidence";

const a = "17900000000000001",
  b = "17900000000000002";
const owner = "17840000000000001",
  tag = "17870000000000001";
const token = "original-facebook-user-token";
const body = () => ({
  id: a,
  owner: { id: owner },
  media_type: "VIDEO",
  media_product_type: "REELS",
  is_ai_generated: true,
});
const original = () => ({
  version: "v27.0",
  token,
  originalMediaId: a,
  expectedOwnerId: owner,
  approvedHashtagId: tag,
  requiredDisclosures: ["synthetic_media"],
  budget: {
    deadlineAtMs: Date.now() + 1000,
    signal: undefined as AbortSignal | undefined,
  },
  maxPages: 1,
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("a caller changing media ID during public lookup cannot turn a different returned ID into original public proof", async () => {
  const input = original();
  let n = 0;
  const reader = createInstagramEvidenceReader(async () => {
    n++;
    if (n === 1) return Response.json(body());
    input.originalMediaId = b;
    return Response.json({ data: [{ id: b }] });
  });
  expect(await reader.readPublic(input)).toEqual({
    kind: "unknown",
    public: false,
    reason: "public_match_absent",
  });
  expect(input.originalMediaId).toBe(b);
});
it("removing caller disclosures while identity is awaited cannot waive the original required AI label", async () => {
  const input = original();
  let calls = 0;
  const reader = createInstagramEvidenceReader(async () => {
    calls++;
    input.requiredDisclosures.splice(0);
    return Response.json({ ...body(), is_ai_generated: false });
  });
  expect(await reader.readPublic(input)).toMatchObject({
    kind: "unknown",
    reason: "required_label_unavailable",
  });
  expect(calls).toBe(1);
  expect(input.requiredDisclosures).toEqual([]);
});
it("renewing caller deadline during public HTTP cannot extend the captured original150ms budget", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const tick = Date.now.bind(Date);
  const start = tick();
  vi.spyOn(performance, "now").mockImplementation(() => tick() - start);
  const input = original();
  input.budget.deadlineAtMs = Date.now() + 150;
  let calls = 0,
    aborted = false;
  const reader = createInstagramEvidenceReader(async (_url, init) => {
    calls++;
    if (calls === 1) {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return Response.json(body());
    }
    input.budget.deadlineAtMs = Date.now() + 2000;
    return new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(
        () => resolve(Response.json({ data: [{ id: a }] })),
        220,
      );
      init?.signal?.addEventListener(
        "abort",
        () => {
          aborted = true;
          clearTimeout(timer);
          reject(new Error("controlled_abort"));
        },
        { once: true },
      );
    });
  });
  const pending = reader.readPublic(input);
  await vi.advanceTimersByTimeAsync(149);
  expect(calls).toBe(2);
  expect(aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(aborted).toBe(true);
  await expect(pending).resolves.toMatchObject({
    kind: "unknown",
    public: false,
    reason: "budget_exhausted",
  });
  expect(calls).toBe(2);
});
it("captures all lookup primitives and does not mutate or freeze caller-owned objects", async () => {
  const input = original(),
    urls: URL[] = [],
    headers: string[] = [];
  const reader = createInstagramEvidenceReader(async (url, init) => {
    urls.push(new URL(String(url)));
    headers.push(new Headers(init?.headers).get("authorization") ?? "");
    if (urls.length === 1) {
      input.version = "v21.0";
      input.token = "changed-token";
      input.originalMediaId = b;
      input.expectedOwnerId = "17840000000000002";
      input.approvedHashtagId = "17870000000000002";
      input.maxPages = 3;
      input.requiredDisclosures.push("unsupported_later_label");
      input.budget.deadlineAtMs = Date.now() + 50000;
      return Response.json(body());
    }
    return Response.json({ data: [{ id: a }] });
  });
  expect(await reader.readPublic(input)).toMatchObject({
    kind: "public",
    receipt: {
      mediaId: a,
      ownerId: owner,
      hashtagId: tag,
      apiVersion: "v27.0",
    },
  });
  expect(urls.map((url) => url.pathname)).toEqual([
    `/v27.0/${a}`,
    `/v27.0/${tag}/top_media`,
  ]);
  expect(headers).toEqual([`Bearer ${token}`, `Bearer ${token}`]);
  for (const object of [input, input.budget, input.requiredDisclosures])
    expect(Object.isFrozen(object)).toBe(false);
});
it("replacing caller signal cannot detach the captured original AbortSignal", async () => {
  const input = original(),
    controller = new AbortController();
  input.budget.signal = controller.signal;
  let aborted = false,
    calls = 0;
  const reader = createInstagramEvidenceReader(async (_url, init) => {
    calls++;
    input.budget.signal = new AbortController().signal;
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener(
        "abort",
        () => {
          aborted = true;
          reject(new Error("original_abort"));
        },
        { once: true },
      );
      queueMicrotask(() => controller.abort());
    });
  });
  expect(await reader.readPublic(input)).toMatchObject({
    kind: "unknown",
    public: false,
  });
  expect(aborted).toBe(true);
  expect(calls).toBe(1);
});
it("container response comparison keeps its captured original locator", async () => {
  const input = {
    version: "v27.0",
    token,
    containerId: a,
    budget: { deadlineAtMs: Date.now() + 1000 },
  };
  const reader = createInstagramEvidenceReader(async () => {
    input.containerId = b;
    return Response.json({ id: b, status_code: "PUBLISHED" });
  });
  expect(await reader.readContainer(input)).toMatchObject({
    kind: "unknown",
    reason: "container_identity_unavailable",
  });
});
it.each([
  "",
  " ",
  "\t",
  " leading",
  "trailing ",
  "internal space",
  "invalid\nline",
  "unicode-🔑",
])("rejects invalid bearer case%# before any request", async (bad) => {
  let calls = 0;
  const reader = createInstagramEvidenceReader(async () => {
    calls++;
    throw new Error("HTTP_forbidden");
  });
  expect(await reader.readPublic({ ...original(), token: bad })).toEqual({
    kind: "unknown",
    public: false,
    reason: "invalid_lookup",
  });
  expect(calls).toBe(0);
});
