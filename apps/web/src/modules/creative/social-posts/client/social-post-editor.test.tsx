// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { IndustryProfileEditor } from "@/modules/brand/client/industry-profile";
import { IndustryProfileScope } from "@/modules/brand/client/industry-profile-scope";
import { SocialPostEditor } from "./social-post-editor";

const identity = vi.hoisted(() => ({
  actorId: "actor",
  id: "studio",
  status: "ready",
}));
vi.mock("../../client/workspace-client", () => ({
  useWorkspace: () => identity,
}));
const workspaceId = "studio";
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => {
    const identity = {
      status: "ready",
      generation: 1,
      actor: { id: "user" },
      selectedWorkspace: { id: workspaceId },
    };
    return { ...identity, current: () => identity };
  },
}));
const subject = { brandId: "brand", productId: null, speakerId: null };
const brief = {
  workspaceId,
  subject,
  platform: "x",
  id: "brief",
  revision: "v1",
  audience: "Founders",
  topic: "Time",
  objective: "Teach",
  takeaway: "Start small",
};
const initial = { setId: "set", revisionId: null, variantId: null, version: 0 };
const variants = [1, 2, 3].map((slot) => ({
  slot,
  variantId: `v${slot}`,
  revisionId: `r${slot}`,
  selection: initial,
  body: `Draft number ${slot}.`,
}));
const selected = {
  setId: "set",
  revisionId: "r1",
  variantId: "v1",
  version: 1,
};
const button = (name: string) =>
  screen.getByRole("button", { name }) as HTMLButtonElement;
const click = async (name: string) => {
  const target = await screen.findByRole("button", { name }, { timeout: 3500 });
  await waitFor(() =>
    expect((target as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(target);
};
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  identity.actorId = "actor";
  vi.unstubAllGlobals();
});
function fixture(mode = "brand_only", withProfile = false) {
  const calls: string[] = [];
  let purpose = "prepare",
    operationId = "";
  const server = vi.fn(async (url: string, init: RequestInit) => {
    const path = url.split("?")[0].replace("/api/creative/social-posts/", "");
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push(path);
    const send = (value: unknown, status = 200) =>
      Response.json(value, { status });
    if (path === "capabilities")
      return send({ available: true, modes: [mode] });
    if (path === "briefs")
      return send(body ? brief : { selection: { subject, platform: "x" } });
    if (path.endsWith("-quote")) {
      operationId = body.operationId;
      purpose = path.includes("recovery-preparation")
        ? "recovery_prepare"
        : path.includes("preparation")
          ? "prepare"
          : path.includes("validation")
            ? "validate"
            : body.refine
              ? "refine"
              : "full";
      return send({
        quoteId: "quote",
        operationId,
        units: "2",
        expiresAt: "2099-01-01T00:00:00Z",
      });
    }
    const job = {
      operationId,
      purpose,
      phase: "queued",
      version: 1,
      checks: {},
    };
    if (
      path === "runs" ||
      path.endsWith("/preparations") ||
      path.endsWith("/recovery-preparations") ||
      path.endsWith("/validations")
    )
      return send(job);
    if (path === `runs/${operationId}`)
      return send({
        ...job,
        phase: "completed",
        version: 5,
        ...(purpose === "full"
          ? {
              setId: "set",
              variants,
              checks: { r1: "valid", r2: "blocked", r3: "valid" },
            }
          : purpose === "refine"
            ? {
                setId: "set",
                variants: [
                  {
                    ...variants[0],
                    revisionId: "new",
                    body: "Refined post",
                    selection: { ...selected, version: 2, revisionId: "new" },
                  },
                ],
                checks: { new: "valid" },
              }
            : purpose === "validate"
              ? { checks: { r1: "blocked" } }
              : {}),
      });
    if (path.startsWith("variants/") && !body) {
      const variant = variants.find((v) => path.endsWith(v.variantId));
      if (!variant) throw Error("missing variant");
      return send({
        ...variant,
        setId: "set",
        selection: initial,
        contextId: "confirmed",
        accepted: false,
        validation: { id: "ok", state: "valid", warningIds: [] },
      });
    }
    if (purpose === "refine" && path.startsWith("runs/") && !body) {
      return send({
        ...job,
        operationId: path.slice(5),
        purpose: "full",
        phase: "completed",
        version: 5,
        setId: "set",
        variants: variants.map((v) => ({
          ...v,
          ...(v.slot === 1 ? { revisionId: "new", body: "Refined post" } : {}),
          selection: { ...selected, version: 2, revisionId: "new" },
        })),
        checks: { new: "valid", r2: "blocked", r3: "valid" },
      });
    }
    if (path.startsWith("preparations/"))
      return send({
        previewId: "preview",
        signature: "signature",
        mode,
        brief,
        facts: ["Identity", "Business summary"].map((statement) => ({
          statement,
          qualifiers: [],
        })),
        rules: [],
        examples:
          mode === "rag"
            ? ["one", "two"].map((sourceId) => ({
                sourceId,
                platform: "x",
                body: `Sample ${sourceId}`,
              }))
            : [],
      });
    if (path === "contexts/preview/confirm")
      return send({
        contextId: "confirmed",
        admissionUntil: "2099-01-01T00:00:00Z",
      });
    if (path.endsWith("/selection"))
      return send({ ...selected, selection: selected });
    if (path.endsWith("/accept"))
      return send({ ...selected, selection: selected, accepted: true });
    if (path.endsWith("/copy")) return send({ text: variants[0].body });
    if (path.endsWith("/cancel"))
      return send({ ...job, phase: "cancelled", version: 2 });
    return send({ error: { code: "SELECTION_CONFLICT" } }, 409);
  });
  vi.stubGlobal("fetch", server);
  const editor = <SocialPostEditor workspaceId={workspaceId} scope={{}} />;
  render(
    withProfile ? (
      <IndustryProfileScope>
        <IndustryProfileEditor workspaceId={workspaceId} niche="finance" />
        {editor}
      </IndustryProfileScope>
    ) : (
      editor
    ),
  );
  return { server, calls };
}
async function fill(mode = "Brand only") {
  await click("Create social post");
  fireEvent.click(await screen.findByRole("radio", { name: mode }));
  if (mode === "Brand only")
    expect(
      screen.queryByRole("radio", { name: "Brand + examples" }),
    ).toBeNull();
  for (const name of ["Audience", "Topic", "Objective", "Takeaway"])
    fireEvent.change(screen.getByRole("textbox", { name }), {
      target: { value: name },
    });
}
async function approve(label: string) {
  const consent = await screen.findByRole("checkbox", {
    name: "I approve this cost and processing",
  });
  expect(button(label).disabled).toBe(true);
  fireEvent.click(consent);
  await click(label);
}
async function generate() {
  await fill();
  await click("Get preparation quote");
  await approve("Start preparation");
  await click("Review sources");
  await click("Confirm sources");
  await click("Get generation quote");
  await approve("Generate 3 posts");
  await click("Select post 1");
}
it("opens and types without spending, waits for two approvals and announces copy only after clipboard success", async () => {
  const { calls } = fixture();
  expect(calls).toEqual([]);
  await generate();
  expect(
    calls.filter((path) => path === "runs" || path.endsWith("/preparations")),
  ).toHaveLength(2);
  await click("Accept revision");
  let release = () => {};
  const writeText = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await click("Copy post");
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(variants[0].body));
  expect(screen.queryByText("Copied to clipboard")).toBeNull();
  await act(async () => release());
  expect(await screen.findByText("Copied to clipboard")).toBeTruthy();
  writeText.mockRejectedValueOnce(new Error("denied"));
  await click("Copy post");
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Copy failed",
  );
  expect(screen.queryByText("Copied to clipboard")).toBeNull();
  expect(calls.filter((path) => path === "runs")).toHaveLength(1);
}, 12000);
it("retains edits during polling, blocks failed validation and invalidates a stale selection", async () => {
  fixture();
  await generate();
  await click("Get validation quote");
  await approve("Validate revision");
  const post = screen.getByRole("textbox", {
    name: "Post 1",
  }) as HTMLTextAreaElement;
  await waitFor(() => expect(post.disabled).toBe(false));
  fireEvent.change(post, { target: { value: "An unsaved edit" } });
  expect(
    await screen.findByText(/Validation blocked/, {}, { timeout: 3000 }),
  ).toBeTruthy();
  expect(post.value).toBe("An unsaved edit");
  expect(button("Accept revision").disabled).toBe(true);
  expect(button("Copy post").disabled).toBe(true);
  await click("Save changes");
  expect((await screen.findByRole("alert")).textContent).toContain(
    "draft changed",
  );
  expect(post.value).toBe("An unsaved edit");
}, 12000);
it("clears the source controls when preparation permission is denied", async () => {
  const { server, calls } = fixture();
  await fill();
  expect(calls).toEqual(["capabilities", "briefs"]);
  server.mockResolvedValueOnce(
    Response.json({ error: { code: "FORBIDDEN" } }, { status: 403 }),
  );
  await click("Get preparation quote");
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Access changed",
  );
  expect(screen.queryByRole("radio")).toBeNull();
  expect(calls).toEqual(["capabilities", "briefs"]);
});
it("cancels using the latest server version and never enqueues another run", async () => {
  const { calls } = fixture();
  await fill();
  await click("Get preparation quote");
  await approve("Start preparation");
  await click("Cancel run");
  expect(await screen.findByText("Run cancelled")).toBeTruthy();
  expect(calls.filter((p) => p.endsWith("/cancel"))).toHaveLength(1);
  expect(calls.filter((p) => p.endsWith("/preparations"))).toHaveLength(1);
});

it("prices a refinement of the exact selected revision and preserves both siblings", async () => {
  const { server } = fixture();
  await generate();
  const instruction = await screen.findByRole("textbox", {
    name: "Refinement instruction",
  });
  fireEvent.change(instruction, { target: { value: "Shorten the opening" } });
  await click("Get refinement quote");
  await approve("Refine post");
  const quote = server.mock.calls
    .map(([, init]) => (init.body ? JSON.parse(String(init.body)) : null))
    .find((body) => body?.refine);
  expect(quote.refine).toEqual({
    revisionId: "r1",
    expectedSelectionVersion: 1,
    instruction: "Shorten the opening",
    processing: "allowed",
  });
  expect(
    await screen.findByDisplayValue("Refined post", {}, { timeout: 3500 }),
  ).toBeTruthy();
  expect(screen.getByDisplayValue("Draft number 2.")).toBeTruthy();
  expect(screen.getByDisplayValue("Draft number 3.")).toBeTruthy();
  expect(button("Copy post").disabled).toBe(true);
}, 12000);

it("clears running validation after cancellation without unlocking acceptance", async () => {
  fixture();
  await generate();
  await click("Get validation quote");
  await approve("Validate revision");
  await click("Cancel run");
  expect(await screen.findByText("Run cancelled")).toBeTruthy();
  expect(screen.queryByText("running")).toBeNull();
  expect(screen.getByText("unavailable")).toBeTruthy();
  expect(button("Accept revision").disabled).toBe(true);
}, 12000);

it("retries the status read after a completed enqueue without offering a second generation", async () => {
  const { server, calls } = fixture();
  await fill();
  await click("Get preparation quote");
  await approve("Start preparation");
  await click("Review sources");
  await click("Confirm sources");
  await click("Get generation quote");
  server
    .mockImplementationOnce(async (_url, init) =>
      Response.json({
        operationId: JSON.parse(String(init.body)).operationId,
        purpose: "full",
        phase: "completed",
        version: 5,
        checks: {},
      }),
    )
    .mockRejectedValueOnce(new Error("offline"));
  await approve("Generate 3 posts");
  await screen.findByRole("alert", {}, { timeout: 3500 });
  expect(button("Get generation quote").disabled).toBe(true);
  await click("Refresh status");
  await click("Select post 1");
  expect(
    calls.filter((path) => path.endsWith("/generation-quote")),
  ).toHaveLength(1);
}, 12000);

it("excludes references locally, invalidates confirmation and requires a fresh quote and consent", async () => {
  const { calls, server } = fixture("rag");
  await fill("Brand + examples");
  await click("Get preparation quote");
  await approve("Start preparation");
  await click("Review sources");
  const exclude = await screen.findByRole("checkbox", {
    name: "Exclude example 1",
  });
  const count = calls.length;
  fireEvent.click(exclude);
  expect(screen.queryByRole("button", { name: "Confirm sources" })).toBeNull();
  await click("Return to brief with exclusions");
  expect(screen.queryByText("Sample one")).toBeNull();
  expect(calls).toHaveLength(count);
  await click("Get preparation quote");
  await screen.findByRole("checkbox", {
    name: "I approve this cost and processing",
  });
  expect(button("Start preparation").disabled).toBe(true);
  const quotes = server.mock.calls
    .filter(([url]) => url.endsWith("/preparation-quote"))
    .map(([, init]) => JSON.parse(String(init.body)));
  expect(quotes.map((q) => q.exclusions)).toEqual([[], ["one"]]);
  expect(quotes[1].operationId).not.toBe(quotes[0].operationId);
  expect(calls.filter((path) => path.endsWith("/preparations"))).toHaveLength(
    1,
  );
}, 12000);

it("removes reviewed references if permission is revoked on confirmation", async () => {
  const { server } = fixture("rag");
  await fill("Brand + examples");
  await click("Get preparation quote");
  await approve("Start preparation");
  await click("Review sources");
  await screen.findByText("Sample one");
  server.mockResolvedValueOnce(
    Response.json({ error: { code: "SOURCE_QUARANTINED" } }, { status: 409 }),
  );
  await click("Confirm sources");
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Access changed",
  );
  expect(screen.queryByText("Sample one")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Get generation quote" }),
  ).toBeNull();
}, 12000);

it("keeps optional guidance separate from quotes, acceptance, export and user edits", async () => {
  const { calls, server } = fixture("brand_only", true);
  await click("Review industry profile");
  fireEvent.change(screen.getByLabelText("Private terms"), {
    target: { value: "Private codename" },
  });
  fireEvent.change(screen.getByLabelText("Claims to verify"), {
    target: { value: "Draft number 1" },
  });
  await click("Use in Studio");
  expect(calls).toEqual([]);
  await click("Create social post");
  fireEvent.click(await screen.findByRole("radio", { name: "Brand only" }));
  const audience = screen.getByRole("textbox", {
    name: "Audience",
  }) as HTMLInputElement;
  expect(audience.value).toBe("");
  await click("Use suggested audience · Finance and risk teams");
  expect(audience.value).toBe("Finance and risk teams");
  fireEvent.change(audience, { target: { value: "Founders" } });
  await click("Edit industry profile");
  fireEvent.change(screen.getByLabelText("Suggested audience"), {
    target: { value: "New suggestion" },
  });
  await click("Use in Studio");
  expect(audience.value).toBe("Founders");
  expect(
    screen.queryByRole("button", { name: /Use suggested audience/ }),
  ).toBeNull();
  for (const name of ["Topic", "Objective", "Takeaway"])
    fireEvent.change(screen.getByRole("textbox", { name }), {
      target: { value: name },
    });
  expect(calls).toEqual(["capabilities", "briefs"]);
  await click("Get preparation quote");
  await approve("Start preparation");
  await click("Review sources");
  await click("Confirm sources");
  await click("Get generation quote");
  await approve("Generate 3 posts");
  await click("Select post 1");
  const text = screen.getByRole("textbox", {
    name: "Post 1",
  }) as HTMLTextAreaElement;
  const before = calls.length;
  fireEvent.click(screen.getByText("Optional review (1)"));
  await click("Claim · Show phrase");
  expect(calls).toHaveLength(before);
  expect(text.value).toEqual(variants[0].body);
  await click("Accept revision");
  expect(await screen.findByText("Accepted")).toBeTruthy();
  expect(button("Export text").disabled).toBe(false);
  fireEvent.change(text, { target: { value: "A 50% improvement!" } });
  expect(button("Export text").disabled).toBe(true);
  await click("Clear industry profile");
  expect(text.value).toBe("A 50% improvement!");
  expect(screen.queryByText(/Optional review/)).toBeNull();
  expect(JSON.stringify(server.mock.calls)).not.toMatch(
    /Private codename|New suggestion|claimsToVerify/,
  );
}, 12000);

it("recovers only the existing run after a lost paid POST and reload without storing draft text or consent", async () => {
  const { server } = fixture();
  await fill();
  await click("Get preparation quote");
  await approve("Start preparation");
  await click("Review sources");
  await click("Confirm sources");
  await click("Get generation quote");
  server
    .mockRejectedValueOnce(new TypeError("lost response"))
    .mockRejectedValueOnce(new Error("offline"));
  await approve("Generate 3 posts");
  await screen.findByRole("alert");
  expect(
    screen.queryByRole("checkbox", {
      name: "I approve this cost and processing",
    }),
  ).toBeNull();
  const submitted = server.mock.calls.filter(([url]) => url.endsWith("/runs"));
  const { operationId } = JSON.parse(String(submitted[0][1].body));
  const stored = JSON.stringify(sessionStorage);
  expect(stored).toContain(operationId);
  expect(stored).not.toMatch(
    /consent|quoteId|topic|Draft number|Business summary|signature|instruction/i,
  );
  cleanup();
  render(<SocialPostEditor workspaceId={workspaceId} scope={{}} />);
  await click("Create social post");
  await screen.findByDisplayValue("Draft number 1.", {}, { timeout: 3500 });
  expect(
    server.mock.calls.filter(([url]) => url.endsWith("/runs")),
  ).toHaveLength(1);
  expect(
    server.mock.calls.filter(([url]) => url.endsWith("/generation-quote")),
  ).toHaveLength(1);
  expect(
    server.mock.calls.some(([url]) => url.includes(`runs/${operationId}?`)),
  ).toBe(true);
  // The first hold may have used the last credits. A fresh admission
  // probe fails, but the existing result is still readable.
  cleanup();
  const before = server.mock.calls.length;
  server.mockResolvedValueOnce(
    Response.json(
      { code: "FOUNDATION_UNAVAILABLE", available: false, modes: [] },
      { status: 503 },
    ),
  );
  render(<SocialPostEditor workspaceId={workspaceId} scope={{}} />);
  await click("Create social post");
  const post = await screen.findByDisplayValue("Draft number 1.");
  expect((post as HTMLTextAreaElement).readOnly).toBe(true);
  expect(
    screen.queryByRole("button", { name: /quote|select post/i }),
  ).toBeNull();
  expect(
    server.mock.calls.slice(before).every(([, init]) => init.method === "GET"),
  ).toBe(true);
  expect(
    server.mock.calls
      .slice(before)
      .some(([url]) => url.includes(`runs/${operationId}?`)),
  ).toBe(true);

  cleanup();
  server
    .mockResolvedValueOnce(
      Response.json({ code: "FOUNDATION_UNAVAILABLE" }, { status: 503 }),
    )
    .mockResolvedValueOnce(
      Response.json({ code: "FORBIDDEN" }, { status: 403 }),
    );
  render(<SocialPostEditor workspaceId={workspaceId} scope={{}} />);
  await click("Create social post");
  await screen.findByText(/Access changed/);
  expect(screen.queryByDisplayValue("Draft number 1.")).toBeNull();
  cleanup();
  identity.actorId = "other";
  render(<SocialPostEditor workspaceId={workspaceId} scope={{}} />);
  await click("Create social post");
  await screen.findByRole("radio", { name: "Brand only" });
  expect(screen.queryByDisplayValue("Draft number 1.")).toBeNull();
}, 12000);

it("clears obsolete revision controls when a refinement is superseded", async () => {
  const { server } = fixture();
  await generate();
  fireEvent.change(
    await screen.findByRole("textbox", { name: "Refinement instruction" }),
    { target: { value: "shorter" } },
  );
  await click("Get refinement quote");
  let id = "";
  server
    .mockImplementationOnce(async (_url, init) => {
      id = JSON.parse(String(init.body)).operationId;
      return Response.json({
        operationId: id,
        purpose: "refine",
        phase: "completed",
        version: 5,
        checks: {},
      });
    })
    .mockImplementationOnce(async () =>
      Response.json({
        operationId: id,
        purpose: "refine",
        phase: "completed",
        version: 5,
        superseded: true,
      }),
    );
  await approve("Refine post");
  await screen.findByText(/superseded/i, {}, { timeout: 3500 });
  expect(screen.queryByDisplayValue("Draft number 1.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Refresh status" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Export text" })).toBeNull();
}, 12000);

it("invalidates acceptance when refresh returns contradictory selections at one version", async () => {
  const { server } = fixture();
  await generate();
  await click("Accept revision");
  await waitFor(() => expect(button("Copy post").disabled).toBe(false));
  for (const [i, v] of variants.entries()) {
    server.mockResolvedValueOnce(
      Response.json({
        ...v,
        setId: "set",
        contextId: "confirmed",
        validation: { id: "ok", state: "valid", warningIds: [] },
        accepted: i === 0,
        selection:
          i === 1
            ? { ...selected, variantId: "v2", revisionId: "r2" }
            : selected,
      }),
    );
  }
  await click("Refresh drafts");
  expect((await screen.findByRole("alert")).textContent).toContain(
    "draft changed",
  );
  expect(button("Copy post").disabled).toBe(true);
}, 12000);

it("requires the original recovery selection before confirming or adopting refreshed sources", async () => {
  const { server } = fixture();
  await generate();
  fireEvent.click(await screen.findByText("Refresh historical sources"));
  await click("Get recovery quote");
  await approve("Prepare recovery");
  await click("Review sources");
  server.mockResolvedValueOnce(
    Response.json({ code: "SELECTION_CONFLICT" }, { status: 409 }),
  );
  await click("Confirm and adopt");
  expect((await screen.findByRole("alert")).textContent).toContain(
    "draft changed",
  );
  expect(
    server.mock.calls.filter(([url]) => url.endsWith("/confirm")),
  ).toHaveLength(2);
  expect(
    server.mock.calls.filter(([url]) => url.endsWith("/context-adoption")),
  ).toHaveLength(0);
}, 12000);

it.each([false, true])(
  "uses the paid recovery target through changed source facts (reload %s)",
  async (reload) => {
    const { server } = fixture();
    await generate();
    fireEvent.click(await screen.findByText("Refresh historical sources"));
    await click("Get recovery quote");
    await approve("Prepare recovery");
    if (reload) {
      cleanup();
      render(<SocialPostEditor workspaceId={workspaceId} scope={{}} />);
      await click("Create social post");
    }
    await click("Review sources");
    await screen.findByRole("button", { name: "Confirm and adopt" });
    expect(screen.queryByDisplayValue(variants[0].body)).toBeNull();
    const replacement = { ...selected, revisionId: "adopted", version: 2 };
    const adopted = {
      ...replacement,
      selection: replacement,
      contextId: "current-facts",
      body: "Draft with current source approval",
      accepted: false,
      validation: null,
    };
    const before = server.mock.calls.length;
    server
      .mockResolvedValueOnce(
        Response.json({ contextId: "current-facts", admissionUntil: null }),
      )
      .mockResolvedValueOnce(
        Response.json({ ...replacement, selection: replacement }),
      )
      .mockResolvedValueOnce(Response.json(adopted));
    await click("Confirm and adopt");
    await screen.findByDisplayValue("Draft with current source approval");
    expect(screen.queryByDisplayValue(variants[1].body)).toBeNull();
    const requests = server.mock.calls.slice(before);
    expect(
      requests.map(([url, init]) => [url.split("?")[0], init.method]),
    ).toEqual([
      ["/api/creative/social-posts/contexts/preview/confirm", "POST"],
      ["/api/creative/social-posts/variants/v1/context-adoption", "POST"],
      ["/api/creative/social-posts/variants/v1", "GET"],
    ]);
    expect(JSON.parse(String(requests[1][1].body))).toMatchObject({
      revisionId: selected.revisionId,
      expectedSelectionVersion: selected.version,
    });
    expect(
      server.mock.calls.filter(([url]) =>
        url.endsWith("/recovery-preparations"),
      ),
    ).toHaveLength(1);
    server.mockResolvedValueOnce(Response.json(adopted));
    await click("Refresh drafts");
    await waitFor(() =>
      expect(button("Get validation quote").disabled).toBe(false),
    );
    expect(
      screen.queryByRole("button", { name: "Get refinement quote" }),
    ).toBeNull();
    expect(screen.getByDisplayValue(adopted.body)).toBeDefined();
  },
  12000,
);

it.each([
  ["cancelled", true],
  ["failed", true],
  ["expired", true],
  ["expired", false],
] as const)(
  "restores original drafts after %s recovery only while authorized (%s)",
  async (phase, authorized) => {
    const operationId = crypto.randomUUID();
    const fullId = crypto.randomUUID();
    sessionStorage.setItem(
      JSON.stringify(["social.run.v1", identity.actorId, workspaceId]),
      JSON.stringify({
        operationId,
        fullId,
        purpose: "recovery_prepare",
        mode: "brand_only",
        target: selected,
        targetSlot: 1,
      }),
    );
    const server = vi.fn(async (url: string, _init: RequestInit) => {
      const path = url.split("?")[0];
      if (path.endsWith("/capabilities"))
        return Response.json({ available: true, modes: ["brand_only"] });
      if (path.endsWith("/briefs"))
        return Response.json({ selection: { subject, platform: "x" } });
      if (path.endsWith(`/runs/${operationId}`))
        return Response.json({
          operationId,
          purpose: "recovery_prepare",
          phase,
          version: 3,
          checks: {},
        });
      if (path.endsWith(`/runs/${fullId}`))
        return Response.json({
          operationId: fullId,
          purpose: "full",
          phase: "completed",
          version: 5,
          checks: { r1: "valid", r2: "valid", r3: "valid" },
          setId: selected.setId,
          variants: variants.map((post) => ({ ...post, selection: selected })),
        });
      const post = variants.find(({ variantId }) =>
        path.endsWith(`/variants/${variantId}`),
      );
      if (!post) throw new Error("Unexpected request");
      if (!authorized && post.slot === 2)
        return Response.json({ code: "SOURCE_QUARANTINED" }, { status: 409 });
      return Response.json({
        ...post,
        setId: selected.setId,
        selection: selected,
        contextId: "confirmed",
        accepted: false,
        validation: { id: "ok", state: "valid", warningIds: [] },
      });
    });
    vi.stubGlobal("fetch", server);
    render(<SocialPostEditor workspaceId={workspaceId} scope={{}} />);
    await click("Create social post");
    await screen.findByText(`Run ${phase}`);
    for (const post of variants) {
      if (authorized) expect(screen.getByDisplayValue(post.body)).toBeDefined();
      else expect(screen.queryByDisplayValue(post.body)).toBeNull();
    }
    expect(server.mock.calls.every(([, init]) => init.method === "GET")).toBe(
      true,
    );
  },
);

it.each(["superseded", "stale"])(
  "tracks validation of an adopted revision when the original generation is %s",
  async (original) => {
    const operationId = crypto.randomUUID();
    const fullId = crypto.randomUUID();
    const storageKey = JSON.stringify([
      "social.run.v1",
      identity.actorId,
      workspaceId,
    ]);
    sessionStorage.setItem(
      storageKey,
      JSON.stringify({
        operationId,
        fullId,
        purpose: "validate",
        mode: "brand_only",
        target: { ...selected, revisionId: "adopted", version: 2 },
      }),
    );
    let validationReads = 0;
    const server = vi.fn(async (url: string, _init: RequestInit) => {
      const path = url.split("?")[0];
      if (path.endsWith("/capabilities"))
        return Response.json({ available: true, modes: ["brand_only"] });
      if (path.endsWith("/briefs"))
        return Response.json({ selection: { subject, platform: "x" } });
      if (path.endsWith(`/runs/${operationId}`)) {
        const version = ++validationReads;
        return Response.json({
          operationId,
          purpose: "validate",
          phase: version === 1 ? "queued" : "completed",
          version,
          checks: version === 1 ? {} : { adopted: "valid" },
        });
      }
      if (path.endsWith(`/runs/${fullId}`))
        return original === "superseded"
          ? Response.json({
              operationId: fullId,
              purpose: "full",
              phase: "completed",
              version: 5,
              superseded: true,
            })
          : Response.json({ code: "CONTEXT_STALE" }, { status: 409 });
      throw new Error("Unexpected request");
    });
    vi.stubGlobal("fetch", server);
    render(<SocialPostEditor workspaceId={workspaceId} scope={{}} />);
    await click("Create social post");
    await screen.findByText("Run queued");
    await screen.findByText("Run completed", {}, { timeout: 3000 });
    expect(sessionStorage.getItem(storageKey)).toContain(operationId);
    expect(validationReads).toBe(2);
    expect(server.mock.calls.every(([, init]) => init.method === "GET")).toBe(
      true,
    );
    expect(screen.queryByRole("button", { name: "Export text" })).toBeNull();

    for (const name of ["Audience", "Topic", "Objective", "Takeaway"])
      fireEvent.change(screen.getByRole("textbox", { name }), {
        target: { value: name },
      });
    server
      .mockResolvedValueOnce(Response.json(brief))
      .mockImplementationOnce(async (_url, init) =>
        Response.json({
          operationId: JSON.parse(String(init.body)).operationId,
          quoteId: "new-quote",
          units: "2",
          expiresAt: "2099-01-01T00:00:00Z",
        }),
      )
      .mockImplementationOnce(async (_url, init) =>
        Response.json({
          operationId: JSON.parse(String(init.body)).operationId,
          purpose: "prepare",
          phase: "queued",
          version: 1,
          checks: {},
        }),
      );
    await click("Get preparation quote");
    await approve("Start preparation");
    expect(
      JSON.parse(sessionStorage.getItem(storageKey) ?? "{}"),
    ).toMatchObject({
      purpose: "prepare",
    });
    expect(sessionStorage.getItem(storageKey)).not.toContain(fullId);
  },
);
