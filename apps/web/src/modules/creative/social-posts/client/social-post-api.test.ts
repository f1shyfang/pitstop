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

const superseded = {
  operationId: "op",
  purpose: "full",
  phase: "completed",
  version: 4,
  superseded: true,
};
it("accepts only the metadata-only superseded result", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  fetcher.mockResolvedValueOnce(Response.json(superseded));
  await expect(api.status("op")).resolves.toEqual(superseded);
  for (const patch of [
    { checks: {} },
    { setId: "old" },
    { variants: [] },
    { purpose: "prepare" },
    { phase: "queued" },
  ]) {
    fetcher.mockResolvedValueOnce(Response.json({ ...superseded, ...patch }));
    await expect(api.status("op")).rejects.toThrow();
  }
});
it("rejects a current run containing stale checks or a selection outside the returned set", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const rows = [1, 2, 3].map((slot) => ({
    slot,
    revisionId: `r${slot}`,
    variantId: `v${slot}`,
    body: "ok",
    selection: { setId: "set", version: 2, variantId: "v1", revisionId: "r1" },
  }));
  const state = {
    phase: "completed",
    purpose: "full",
    operationId: "op",
    version: 4,
    setId: "set",
    variants: rows,
    checks: { r1: "valid", r2: "blocked", r3: "valid" },
  };
  for (const change of [
    { checks: { ...state.checks, old: "valid" } },
    { checks: { r1: "valid" } },
    {
      variants: rows.map((r) => ({
        ...r,
        selection: { ...r.selection, revisionId: "r2" },
      })),
    },
  ]) {
    fetcher.mockResolvedValueOnce(Response.json({ ...state, ...change }));
    await expect(api.status("op")).rejects.toMatchObject({
      code: "CONTEXT_STALE",
    });
  }
});
it("downloads only the exact checked text including Unicode and newlines", async () => {
  const text = "Café ⛽\nSecond line\n";
  const createObjectURL = vi.fn((_blob: Blob) => "blob:post");
  const click = vi.fn();
  vi.stubGlobal("URL", { createObjectURL, revokeObjectURL: vi.fn() });
  vi.stubGlobal("document", { createElement: () => ({ click }) });
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ text: text.trim() }))
      .mockResolvedValueOnce(Response.json({ text })),
  );
  const chosen = { revisionId: "r", variantId: "v", setId: "s", version: 1 };
  await expect(api.output("export", chosen, text)).rejects.toThrow(
    "SELECTION_CONFLICT",
  );
  expect(click).not.toHaveBeenCalled();
  await api.output("export", chosen, text);
  const blob = createObjectURL.mock.calls[0][0];
  expect(Buffer.from(await blob.arrayBuffer())).toEqual(Buffer.from(text));
  expect(click).toHaveBeenCalledTimes(1);
});
