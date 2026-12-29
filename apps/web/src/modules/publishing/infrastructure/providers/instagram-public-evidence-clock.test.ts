import { performance } from "node:perf_hooks";
import { afterEach, expect, it, vi } from "vitest";
import { createInstagramEvidenceReader } from "./instagram-public-evidence";

const mediaId = "17900000000000001",
  ownerId = "17840000000000001",
  hashtagId = "17870000000000001";
const token = "controlled-original-user-token";
const identity = () => ({
  id: mediaId,
  owner: { id: ownerId },
  media_type: "VIDEO",
  media_product_type: "REELS",
  is_ai_generated: true,
});
const original = (ms = 150) => ({
  version: "v27.0",
  token,
  originalMediaId: mediaId,
  expectedOwnerId: ownerId,
  approvedHashtagId: hashtagId,
  requiredDisclosures: ["synthetic_media"],
  budget: { deadlineAtMs: Date.now() + ms },
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("wall rollback between actual GETs cannot renew the one original physical150ms budget", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const tick = Date.now.bind(Date);
  const start = tick();
  vi.spyOn(performance, "now").mockImplementation(() => tick() - start);
  const input = original();
  let calls = 0,
    aborted = false;
  const reader = createInstagramEvidenceReader(async (_url, init) => {
    calls++;
    if (calls === 1) {
      await new Promise((resolve) => setTimeout(resolve, 40));
      vi.spyOn(Date, "now").mockImplementation(() => tick() - 1000);
      return Response.json(identity());
    }
    return new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(
        () => resolve(Response.json({ data: [{ id: mediaId }] })),
        220,
      );
      init?.signal?.addEventListener(
        "abort",
        () => {
          aborted = true;
          clearTimeout(timer);
          reject(new Error("original_physical_abort"));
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
it("terminal JSON parsing cannot return public after physical expiry while wall time is rolled back", async () => {
  const input = original(),
    realNow = Date.now.bind(Date),
    parse = JSON.parse;
  let calls = 0,
    delayed = false;
  vi.spyOn(JSON, "parse").mockImplementation((text, reviver) => {
    if (!delayed && text.includes('"data":[{"id"')) {
      delayed = true;
      const started = performance.now();
      while (performance.now() - started < 180) {
        /* controlled synchronous parse cost */
      }
    }
    return parse(text, reviver);
  });
  const reader = createInstagramEvidenceReader(async () => {
    calls++;
    if (calls === 1) {
      vi.spyOn(Date, "now").mockImplementation(() => realNow() - 1000);
      return Response.json(identity());
    }
    return Response.json({ data: [{ id: mediaId }] });
  });
  const started = performance.now(),
    result = await reader.readPublic(input);
  expect(delayed).toBe(true);
  expect(performance.now() - started).toBeGreaterThan(150);
  expect(result).toMatchObject({
    kind: "unknown",
    public: false,
    reason: "budget_exhausted",
  });
  expect(calls).toBe(2);
});
it("wall clock advancing past the original deadline blocks a next GET even before physical cutoff", async () => {
  const input = original(1000),
    realNow = Date.now.bind(Date);
  let calls = 0;
  const reader = createInstagramEvidenceReader(async () => {
    calls++;
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + 2000);
    return Response.json(identity());
  });
  expect(await reader.readPublic(input)).toMatchObject({
    kind: "unknown",
    reason: "budget_exhausted",
  });
  expect(calls).toBe(1);
});
it("hard25second input bound is checked at entry, while a later large rollback does not replace a still-live physical budget", async () => {
  const input = original(1000),
    realNow = Date.now.bind(Date);
  let calls = 0;
  const reader = createInstagramEvidenceReader(async () => {
    calls++;
    if (calls === 1) {
      vi.spyOn(Date, "now").mockImplementation(() => realNow() - 50_000);
      return Response.json(identity());
    }
    return Response.json({ data: [{ id: mediaId }] });
  });
  expect(await reader.readPublic(input)).toMatchObject({
    kind: "public",
    receipt: { mediaId, ownerId, hashtagId },
  });
  expect(calls).toBe(2);
});
