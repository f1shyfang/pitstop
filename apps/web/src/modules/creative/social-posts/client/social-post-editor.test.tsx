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
      purpose = path.includes("preparation")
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
