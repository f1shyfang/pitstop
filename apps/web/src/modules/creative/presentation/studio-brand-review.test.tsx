// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/client/api-fetch";
import { brandImageInputRequirement } from "../domain/generation-input-requirements";
import { StudioBuilder } from "./studio-builder";

const h = vi.hoisted(() => ({
  request: vi.fn(),
  generation: 1,
  sessionId: "session-a",
  workspaceId: "ac000000-0000-4000-8000-000000000001",
  actorId: "actor-a",
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, sessionId: h.sessionId }),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("tab=images"),
}));
vi.mock("next/image", () => ({
  default: ({
    unoptimized: _unoptimized,
    ...props
  }: ComponentProps<"img"> & { unoptimized?: boolean }) => (
    // biome-ignore lint/performance/noImgElement: controlled Next Image mock needs native load/error events.
    <img {...props} alt={props.alt ?? ""} />
  ),
}));
const api = { request: h.request, isCurrent: () => true };
vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspace: () => ({
    status: "ready",
    id: h.workspaceId,
    actorId: h.actorId,
    generation: h.generation,
  }),
  useWorkspaceApi: () => api,
  workspaceScopeKey: () => `${h.actorId}:${h.workspaceId}:${h.generation}`,
  uploadCreativeMedia: vi.fn(),
}));
vi.mock("@/components/fastlane/app", () => ({
  UploadArea: () => <span>Controlled media upload</span>,
}));
vi.mock("@/components/fastlane/ui", () => ({
  Button: ({
    children,
    href,
    ...props
  }: ComponentProps<"button"> & { href?: string }) =>
    href ? (
      <a href={href}>{children}</a>
    ) : (
      <button type="button" {...props}>
        {children}
      </button>
    ),
  Empty: ({ title }: { title: string }) => <p>{title}</p>,
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
  Pills: () => null,
}));
const imageId = "ac000000-0000-4000-8000-000000000002";
const creativeId = "ac000000-0000-4000-8000-000000000003";
const variantId = "ac000000-0000-4000-8000-000000000004";
const quoteId = "ac000000-0000-4000-8000-000000000005";
const jobId = "ac000000-0000-4000-8000-000000000006";
const model = "configured-image-contract";
const review = () => ({
  formatKey: "ai",
  modeKey: "ai:image",
  model,
  capabilityVersion: "controlled-version",
  requirement: brandImageInputRequirement,
  eligible: true,
  reason: null,
  brandRef: { id: h.workspaceId, version: "7", contentHash: "a".repeat(64) },
  context: {
    facts: [{ key: "name", value: "Approved customer Brand", source: "user" }],
    sellingMode: "products",
    products: [],
    rules: { do: ["Show real product details"], dont: [] },
  },
  image: {
    assetId: imageId,
    version: "2",
    mimeType: "image/png",
    measuredBytes: 123,
    usage: "general_photo",
    productId: null,
  },
});
const quote = () => ({
  quoteId,
  price: { kind: "included", action: "creative.static", units: "1" },
  expiresAt: "2027-01-01T00:00:00Z",
  inputHash: "b".repeat(64),
});
beforeEach(() => {
  h.generation = 1;
  h.sessionId = "session-a";
  h.actorId = "actor-a";
  h.workspaceId = "ac000000-0000-4000-8000-000000000001";
  h.request.mockReset();
  h.request.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path.endsWith("/capabilities"))
      return {
        capabilities: [
          {
            formatKey: "ai",
            modeKey: "ai:image",
            available: true,
            options: [],
            models: [
              {
                id: model,
                label: "Configured image",
                operation: "image",
                inputRequirement: brandImageInputRequirement,
              },
            ],
          },
        ],
      };
    if (path.includes("/media?")) return { media: [] };
    if (path.includes("/sets?")) return { sets: [] };
    if (path.includes("/brand-reference?")) return review();
    if (path.endsWith("/creatives"))
      return {
        creative: { id: creativeId, title: "Images draft", version: 1 },
      };
    if (path.endsWith("/variants"))
      return { variant: { id: variantId, inputHash: "draft" } };
    if (path.endsWith("/quotes")) return quote();
    if (path.endsWith("/jobs")) return { jobId, state: "queued" };
    throw Error(`Unexpected controlled request ${init?.method} ${path}`);
  });
});
afterEach(cleanup);
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
async function prepareDraft(notify = vi.fn()) {
  const view = render(
    <StudioBuilder slug="ai" notify={notify} onSaved={vi.fn()} />,
  );
  await waitFor(() =>
    expect(screen.queryByText("Loading verified media…")).toBeNull(),
  );
  fireEvent.change(screen.getByLabelText("Prompt"), {
    target: { value: "Use the reviewed real Brand image" },
  });
  click("Save draft");
  await screen.findByText(/Saved draft/);
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Review Brand image input" }),
    ).toHaveProperty("disabled", false),
  );
  return view;
}
async function reviewAndInspect() {
  click("Review Brand image input");
  await screen.findByText(/Approved customer Brand/);
  expect(
    screen.queryByRole("img", { name: "Exact Brand reference image" }),
  ).toBeNull();
  click("Inspect exact Brand image");
  const image = await screen.findByRole("img", {
    name: "Exact Brand reference image",
  });
  expect(image.getAttribute("src")).toBe(
    `/api/workspaces/${h.workspaceId}/creative/media/${imageId}/preview?version=2`,
  );
  expect(
    screen.getByRole("button", { name: "Use reviewed Brand input" }),
  ).toHaveProperty("disabled", true);
  fireEvent.load(image);
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "I reviewed this exact Brand image and context",
    }),
  );
  click("Use reviewed Brand input");
}
it("requires explicit exact private image/context review before a bound quote and separate approval", async () => {
  await prepareDraft();
  expect(
    screen.getByRole("button", { name: "Get current quote" }),
  ).toHaveProperty("disabled", true);
  expect(
    h.request.mock.calls.some(([path]) => path.includes("/brand-reference?")),
  ).toBe(false);
  await reviewAndInspect();
  click("Get current quote");
  await screen.findByText("Included · 1 static output");
  const command = h.request.mock.calls.find(([path]) =>
    path.endsWith("/quotes"),
  );
  expect(JSON.parse(command?.[1].body)).toMatchObject({
    creativeId,
    variantId,
    model,
    brandRef: review().brandRef,
    media: [],
    sets: [],
  });
  expect(new Headers(command?.[1].headers).get("Idempotency-Key")).toMatch(
    /^[a-f0-9-]{36}$/,
  );
  expect(h.request.mock.calls.some(([path]) => path.endsWith("/jobs"))).toBe(
    false,
  );
  click("Approve and generate · Included · 1 static output");
  await screen.findByText(`Job ${jobId}`);
  const submit = h.request.mock.calls.find(([path]) => path.endsWith("/jobs"));
  expect(JSON.parse(submit?.[1].body)).toEqual({ quoteId, approved: true });
});
it("locks an ambiguous quote to its byte-identical request and key until exact retry resolves", async () => {
  let attempts = 0;
  const original = h.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  h.request.mockImplementation(async (path, init) => {
    if (path.endsWith("/quotes") && ++attempts === 1)
      throw Error("Response lost");
    return original(path, init);
  });
  await prepareDraft();
  await reviewAndInspect();
  click("Get current quote");
  await screen.findByRole("button", { name: "Retry exact quote request" });
  expect(
    screen.getByRole("button", { name: "Save a new draft revision" }),
  ).toHaveProperty("disabled", true);
  const prior = (screen.getByLabelText("Prompt") as HTMLTextAreaElement).value;
  fireEvent.change(screen.getByLabelText("Prompt"), {
    target: { value: "Do not replace unknown input" },
  });
  expect(screen.getByLabelText("Prompt")).toHaveProperty("value", prior);
  click("Retry exact quote request");
  await screen.findByText("Included · 1 static output");
  const commands = h.request.mock.calls.filter(([path]) =>
    path.endsWith("/quotes"),
  );
  expect(commands).toHaveLength(2);
  expect(commands[1][1]).toEqual(commands[0][1]);
});
it("recovers stale Brand rejection by deliberate new review without losing the saved draft or prompt", async () => {
  let attempts = 0;
  let newer = false;
  const original = h.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  h.request.mockImplementation(async (path, init) => {
    if (path.endsWith("/quotes") && ++attempts === 1)
      throw new ApiError("CONFLICT", "Reviewed Brand context changed.", 409);
    if (path.includes("/brand-reference?"))
      return newer
        ? {
            ...review(),
            brandRef: {
              ...review().brandRef,
              version: "8",
              contentHash: "c".repeat(64),
            },
          }
        : review();
    return original(path, init);
  });
  await prepareDraft();
  await reviewAndInspect();
  click("Get current quote");
  await screen.findByText(/Reviewed Brand context changed/);
  expect(screen.getByLabelText("Prompt")).toHaveProperty(
    "value",
    "Use the reviewed real Brand image",
  );
  expect(
    screen.getByRole("button", { name: "Get current quote" }),
  ).toHaveProperty("disabled", true);
  newer = true;
  await reviewAndInspect();
  click("Get current quote");
  await screen.findByText("Included · 1 static output");
  const commands = h.request.mock.calls.filter(([path]) =>
    path.endsWith("/quotes"),
  );
  expect(commands).toHaveLength(2);
  expect(JSON.parse(commands[1][1].body).brandRef).toMatchObject({
    version: "8",
    contentHash: "c".repeat(64),
  });
  expect(new Headers(commands[1][1].headers).get("Idempotency-Key")).not.toBe(
    new Headers(commands[0][1].headers).get("Idempotency-Key"),
  );
  expect(
    h.request.mock.calls.filter(([path]) => path.endsWith("/variants")),
  ).toHaveLength(1);
});

it("requires a successful exact preview and ignores obsolete preview events after refresh", async () => {
  await prepareDraft();
  click("Review Brand image input");
  await screen.findByText(/Approved customer Brand/);
  click("Inspect exact Brand image");
  const first = await screen.findByRole("img", {
    name: "Exact Brand reference image",
  });
  fireEvent.error(first);
  expect(
    screen.getByRole("button", { name: "Use reviewed Brand input" }),
  ).toHaveProperty("disabled", true);
  click("Inspect exact Brand image");
  const second = await screen.findByRole("img", {
    name: "Exact Brand reference image",
  });
  expect(second).not.toBe(first);
  fireEvent.load(first);
  expect(
    screen.getByRole("button", { name: "Use reviewed Brand input" }),
  ).toHaveProperty("disabled", true);
  fireEvent.load(second);
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "I reviewed this exact Brand image and context",
    }),
  );
  click("Use reviewed Brand input");
  click("Refresh Brand input");
  await screen.findByText(/Approved customer Brand/);
  fireEvent.load(second);
  expect(
    screen.queryByRole("img", { name: "Exact Brand reference image" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "Use reviewed Brand input" }),
  ).toHaveProperty("disabled", true);
  expect(
    screen.getByRole("button", { name: "Get current quote" }),
  ).toHaveProperty("disabled", true);
  expect(h.request.mock.calls.some(([path]) => path.endsWith("/quotes"))).toBe(
    false,
  );
});
it("retries an unavailable Brand read without writes or losing the saved prompt", async () => {
  let reads = 0;
  const original = h.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  h.request.mockImplementation(async (path, init) => {
    if (path.includes("/brand-reference?") && ++reads === 1)
      throw new ApiError(
        "PROVIDER_UNAVAILABLE",
        "Current Brand review is unavailable.",
        503,
      );
    return original(path, init);
  });
  await prepareDraft();
  const writes = h.request.mock.calls.filter(
    ([, init]) => init?.method === "POST",
  ).length;
  click("Review Brand image input");
  await screen.findByText("Current Brand review is unavailable.");
  click("Retry Brand input read");
  await screen.findByText(/Approved customer Brand/);
  expect(
    h.request.mock.calls.filter(([, init]) => init?.method === "POST"),
  ).toHaveLength(writes);
  expect(screen.getByLabelText("Prompt")).toHaveProperty(
    "value",
    "Use the reviewed real Brand image",
  );
});
it("does not install a held Brand read after the author changes the draft", async () => {
  let finish!: (value: unknown) => void;
  const original = h.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  h.request.mockImplementation((path, init) =>
    path.includes("/brand-reference?")
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : original(path, init),
  );
  await prepareDraft();
  click("Review Brand image input");
  await waitFor(() => expect(finish).toBeDefined());
  fireEvent.change(screen.getByLabelText("Prompt"), {
    target: { value: "Keep my newer unsaved prompt" },
  });
  await act(async () => finish(review()));
  expect(screen.queryByText(/Approved customer Brand/)).toBeNull();
  expect(screen.getByLabelText("Prompt")).toHaveProperty(
    "value",
    "Keep my newer unsaved prompt",
  );
  expect(h.request.mock.calls.some(([path]) => path.endsWith("/quotes"))).toBe(
    false,
  );
});
it.each(
  ["read", "quote", "approval"].flatMap((stage) =>
    ["actor", "workspace", "session", "generation"].map((change) => [
      stage,
      change,
    ]),
  ),
)(
  "ignores late %s success after an independent %s change",
  async (stage, change) => {
    let finish!: (value: unknown) => void;
    const original = h.request.getMockImplementation();
    if (!original) throw Error("Missing transport");
    h.request.mockImplementation((path, init) =>
      (stage === "read" && path.includes("/brand-reference?")) ||
      (stage === "quote" && path.endsWith("/quotes")) ||
      (stage === "approval" && path.endsWith("/jobs"))
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : original(path, init),
    );
    const notify = vi.fn();
    const view = await prepareDraft(notify);
    notify.mockClear();
    if (stage === "read") click("Review Brand image input");
    else {
      await reviewAndInspect();
      click("Get current quote");
      if (stage === "approval") {
        await screen.findByText("Included · 1 static output");
        click("Approve and generate · Included · 1 static output");
      }
    }
    await waitFor(() => expect(finish).toBeDefined());
    if (change === "actor") h.actorId = "actor-b";
    if (change === "workspace")
      h.workspaceId = "ac000000-0000-4000-8000-000000000099";
    if (change === "session") h.sessionId = "session-b";
    if (change === "generation") h.generation = 2;
    view.rerender(
      <StudioBuilder slug="ai" notify={notify} onSaved={vi.fn()} />,
    );
    await act(async () =>
      finish(
        stage === "read"
          ? review()
          : stage === "quote"
            ? quote()
            : { jobId, state: "queued" },
      ),
    );
    expect(screen.queryByText(/Approved customer Brand/)).toBeNull();
    expect(screen.queryByText("Included · 1 static output")).toBeNull();
    expect(screen.queryByText(`Job ${jobId}`)).toBeNull();
    expect(notify).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Prompt")).toHaveProperty("value", "");
  },
);
it.each(["foreign", "malformed", "ineligible"])(
  "does not authorize quote from %s Brand readback",
  async (mode) => {
    const original = h.request.getMockImplementation();
    if (!original) throw Error("Missing transport");
    h.request.mockImplementation((path, init) =>
      path.includes("/brand-reference?")
        ? Promise.resolve(
            mode === "foreign"
              ? { ...review(), brandRef: { ...review().brandRef, id: imageId } }
              : mode === "malformed"
                ? {
                    ...review(),
                    brandRef: { ...review().brandRef, contentHash: "" },
                  }
                : {
                    ...review(),
                    eligible: false,
                    image: null,
                    reason: "Current Brand has more than one source.",
                  },
          )
        : original(path, init),
    );
    await prepareDraft();
    click("Review Brand image input");
    if (mode === "ineligible")
      await screen.findByText("Current Brand has more than one source.");
    else await screen.findByRole("button", { name: "Retry Brand input read" });
    expect(
      screen.queryByRole("button", { name: "Inspect exact Brand image" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Get current quote" }),
    ).toHaveProperty("disabled", true);
    expect(
      h.request.mock.calls.some(([path]) => path.endsWith("/quotes")),
    ).toBe(false);
  },
);
it("retains selected ordinary media in the draft and refuses to drop it for a Brand quote", async () => {
  const original = h.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  h.request.mockImplementation((path, init) =>
    path.includes("/media?")
      ? Promise.resolve({
          media: [
            {
              id: imageId,
              version: 2,
              status: "ready",
              mediaType: "image",
              mimeType: "image/png",
              bytes: 123,
            },
          ],
        })
      : original(path, init),
  );
  await prepareDraft();
  fireEvent.click(
    screen.getByRole("checkbox", { name: `Select media ${imageId} version 2` }),
  );
  click("Save draft");
  await screen.findByRole("button", { name: "Save a new draft revision" });
  await reviewAndInspect();
  expect(
    screen.getByRole("button", { name: "Get current quote" }),
  ).toHaveProperty("disabled", true);
  expect(screen.getByText(/Your draft keeps those exact choices/)).toBeTruthy();
  const writes = h.request.mock.calls.filter(([path]) =>
    path.endsWith("/variants"),
  );
  expect(JSON.parse(writes[1][1].body).input.media).toEqual([
    { assetId: imageId, version: 2 },
  ]);
  expect(h.request.mock.calls.some(([path]) => path.endsWith("/quotes"))).toBe(
    false,
  );
});
it("retries an ambiguous approved job with the same key/body and prevents overlapping submits", async () => {
  let attempts = 0;
  let finish!: (value: unknown) => void;
  const original = h.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  h.request.mockImplementation(async (path, init) => {
    if (path.endsWith("/jobs")) {
      if (++attempts === 1) throw Error("Lost accepted job reply");
      return new Promise((resolve) => {
        finish = resolve;
      });
    }
    return original(path, init);
  });
  await prepareDraft();
  await reviewAndInspect();
  click("Get current quote");
  await screen.findByText("Included · 1 static output");
  click("Approve and generate · Included · 1 static output");
  await screen.findByRole("button", { name: "Retry exact generation request" });
  expect(
    screen.getByRole("button", { name: "Save a new draft revision" }),
  ).toHaveProperty("disabled", true);
  const retry = screen.getByRole("button", {
    name: "Retry exact generation request",
  });
  await act(async () => {
    fireEvent.click(retry);
    fireEvent.click(retry);
  });
  expect(attempts).toBe(2);
  await act(async () => finish({ jobId, state: "queued" }));
  await screen.findByText(`Job ${jobId}`);
  const commands = h.request.mock.calls.filter(([path]) =>
    path.endsWith("/jobs"),
  );
  expect(commands[1][1]).toEqual(commands[0][1]);
});
it("never treats an unexpected quote body as approval authority", async () => {
  const original = h.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  h.request.mockImplementation((path, init) =>
    path.endsWith("/quotes")
      ? Promise.resolve({ ...quote(), quoteId: "malformed-receipt" })
      : original(path, init),
  );
  await prepareDraft();
  await reviewAndInspect();
  click("Get current quote");
  await screen.findByRole("button", { name: "Retry exact quote request" });
  expect(
    screen.queryByRole("button", { name: /Approve and generate/ }),
  ).toBeNull();
  expect(h.request.mock.calls.some(([path]) => path.endsWith("/jobs"))).toBe(
    false,
  );
});
it("keeps approval disabled for an expired acknowledged quote", async () => {
  const original = h.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  h.request.mockImplementation((path, init) =>
    path.endsWith("/quotes")
      ? Promise.resolve({ ...quote(), expiresAt: "2000-01-01T00:00:00Z" })
      : original(path, init),
  );
  await prepareDraft();
  await reviewAndInspect();
  click("Get current quote");
  await screen.findByText(/This quote expired/);
  expect(
    screen.getByRole("button", {
      name: "Approve and generate · Included · 1 static output",
    }),
  ).toHaveProperty("disabled", true);
  expect(h.request.mock.calls.some(([path]) => path.endsWith("/jobs"))).toBe(
    false,
  );
});

it("rejects an unsupported advertised requirement without guessing a reference contract", async () => {
  const original = h.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  h.request.mockImplementation((path, init) =>
    path.endsWith("/capabilities")
      ? Promise.resolve({
          capabilities: [
            {
              formatKey: "ai",
              modeKey: "ai:image",
              available: true,
              options: [],
              models: [
                {
                  id: model,
                  operation: "image",
                  inputRequirement: {
                    ...brandImageInputRequirement,
                    imageCount: 2,
                  },
                },
              ],
            },
          ],
        })
      : original(path, init),
  );
  render(<StudioBuilder slug="ai" notify={vi.fn()} onSaved={vi.fn()} />);
  await screen.findByText(/input requirement is not supported/);
  expect(
    screen.getByRole("button", { name: "Get current quote" }),
  ).toHaveProperty("disabled", true);
  expect(
    h.request.mock.calls.some(
      ([path]) =>
        path.includes("/brand-reference?") || path.endsWith("/quotes"),
    ),
  ).toBe(false);
});
it("does not approve a quote without a displayable authoritative price", async () => {
  const original = h.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  h.request.mockImplementation((path, init) =>
    path.endsWith("/quotes")
      ? Promise.resolve({ ...quote(), price: { kind: "unknown" } })
      : original(path, init),
  );
  await prepareDraft();
  await reviewAndInspect();
  click("Get current quote");
  await screen.findByText(/no displayable authoritative price/);
  expect(
    screen.getByRole("button", {
      name: "Approve and generate · price unavailable",
    }),
  ).toHaveProperty("disabled", true);
  expect(h.request.mock.calls.some(([path]) => path.endsWith("/jobs"))).toBe(
    false,
  );
});
it("requires a deliberate new review after definitive job rejection and retains the draft", async () => {
  const original = h.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  h.request.mockImplementation((path, init) =>
    path.endsWith("/jobs")
      ? Promise.reject(new ApiError("CONFLICT", "Current input changed.", 409))
      : original(path, init),
  );
  await prepareDraft();
  await reviewAndInspect();
  click("Get current quote");
  await screen.findByText("Included · 1 static output");
  click("Approve and generate · Included · 1 static output");
  await screen.findByText(/Current input changed/);
  expect(
    screen.getByRole("button", { name: "Get current quote" }),
  ).toHaveProperty("disabled", true);
  expect(
    screen.queryByRole("button", { name: "Retry exact generation request" }),
  ).toBeNull();
  expect(screen.getByLabelText("Prompt")).toHaveProperty(
    "value",
    "Use the reviewed real Brand image",
  );
  await reviewAndInspect();
  click("Get current quote");
  await screen.findByText("Included · 1 static output");
  expect(
    h.request.mock.calls.filter(([path]) => path.endsWith("/variants")),
  ).toHaveLength(1);
  const writes = h.request.mock.calls.filter(([path]) =>
    path.endsWith("/quotes"),
  );
  expect(writes).toHaveLength(2);
  expect(new Headers(writes[1][1].headers).get("Idempotency-Key")).not.toBe(
    new Headers(writes[0][1].headers).get("Idempotency-Key"),
  );
});

// These direct API fixtures do not mount Identity; real refresh recovery has its own mounted suite.
vi.mock("./reviewed-brand-recovery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./reviewed-brand-recovery")>()),
  useBrandRecoveryScope: () => ({
    key: "direct-api-fixture",
    journey: "test",
    authorized: () => false,
  }),
}));
