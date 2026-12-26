import { afterEach, expect, it, vi } from "vitest";
import { socialPostApi, type Ticket } from "./social-post-api";

const workspace = "workspace-1";
const selection = {
  platform: "x",
  subject: { brandId: "owner", productId: null, speakerId: null },
};
const api = socialPostApi(workspace, {});
const ticket: Ticket = {
  purpose: "prepare",
  resource: "brief",
  operationId: "op",
  quoteId: "quote",
  units: "3",
  expiresAt: "2099-01-01T00:00:00Z",
};
afterEach(() => {
  vi.unstubAllGlobals();
});
it("returns only the server-approved modes and subject for the active workspace", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ available: true, modes: ["brand_only"] }),
    )
    .mockResolvedValueOnce(Response.json({ selection }));
  vi.stubGlobal("fetch", fetcher);
  const sources = await api.sources();
  expect(sources).toEqual({ ...selection, modes: ["brand_only"] });
  expect(fetcher).toHaveBeenCalledWith(
    "/api/creative/social-posts/capabilities?workspaceId=workspace-1",
    expect.objectContaining({
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
    }),
  );
  await expect(
    api.prepare(sources, "rag", {
      audience: "a",
      topic: "b",
      objective: "c",
      takeaway: "d",
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("never spends without affirmative consent and a current quote", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  await expect(api.submit(ticket, false)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await expect(
    api.submit({ ...ticket, expiresAt: "2020-01-01T00:00:00Z" }, true),
  ).rejects.toMatchObject({ code: "QUOTE_EXPIRED" });
  expect(fetcher).not.toHaveBeenCalled();
});
it("discards a response from the prior actor and workspace generation", async () => {
  let current = true;
  const fetcher = vi.fn(async () => {
    current = false;
    return Response.json({ available: true, modes: ["brand_only"] });
  });
  vi.stubGlobal("fetch", fetcher);
  const scoped = socialPostApi(workspace, { isCurrent: () => current });
  await expect(scoped.sources()).rejects.toMatchObject({ name: "AbortError" });
  await expect(scoped.submit(ticket, true)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it.each([
  { ids: ["one"], code: "INSUFFICIENT_EXAMPLES" },
  { ids: ["one", "one"], code: "INSUFFICIENT_EXAMPLES" },
  { ids: ["one", "two", "one"], code: "INSUFFICIENT_EXAMPLES" },
  { ids: ["one", "excluded"], code: "CONTEXT_STALE" },
])(
  "rejects sparse or excluded examples $ids without switching to brand-only",
  async ({ ids, code }) => {
    const fetcher = vi.fn().mockResolvedValue(
      Response.json({
        mode: "rag",
        previewId: "preview",
        signature: "signature",
        brief: {
          ...selection,
          id: "b",
          revision: "r",
          workspaceId: workspace,
          audience: "a",
          topic: "t",
          objective: "o",
          takeaway: "t",
        },
        facts: ["identity", "summary"].map((statement) => ({
          statement,
          qualifiers: [],
        })),
        rules: [],
        examples: ids.map((sourceId) => ({
          sourceId,
          body: sourceId,
          platform: "x",
        })),
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    await expect(api.preview("op", "rag", ["excluded"])).rejects.toMatchObject({
      code,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  },
);
it("does not copy substituted text or repeat a paid request on failure", async () => {
  const writeText = vi.fn();
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const fetcher = vi
    .fn()
    .mockResolvedValue(Response.json({ text: "different" }));
  vi.stubGlobal("fetch", fetcher);
  await expect(
    api.output(
      "copy",
      { revisionId: "r", variantId: "v", setId: "set", version: 4 },
      "expected",
    ),
  ).rejects.toMatchObject({ code: "SELECTION_CONFLICT" });
  expect(writeText).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledTimes(1);
});
