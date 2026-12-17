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
import { Composer } from "./app";
import { mediaChoiceProblem, parseMessageMedia } from "./workspace-chat-media";

const route = vi.hoisted(() => ({
  session: "session-a",
  path: "/home",
  replace: vi.fn(),
  actor: "actor-a",
  workspace: "workspace-a",
  generation: 1,
  role: "owner",
  currentGeneration: 1,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => route.path,
  useRouter: () => ({ replace: route.replace }),
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    sessionId: route.session,
  }),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => {
    const value = {
      status: "ready",
      actor: { id: route.actor },
      selectedWorkspace: { id: route.workspace, role: route.role },
      generation: route.generation,
      refresh: vi.fn(),
      clear: vi.fn(),
    };
    return {
      ...value,
      current: () => ({ ...value, generation: route.currentGeneration }),
    };
  },
}));
vi.mock("@/modules/billing/client/PilotUsage", () => ({
  PilotAccountStatus: () => null,
}));
vi.mock("@/modules/performance/client/HomeSummary", () => ({
  HomeSummary: () => null,
}));
vi.mock("./brand", () => ({ Brand: () => null }));
vi.mock("./extras", () => ({ Extras: () => null }));
vi.mock("./settings", () => ({ Settings: () => null }));
vi.mock("./strategy", () => ({ Strategy: () => null }));
vi.mock("./studio", () => ({ Studio: () => null }));

const id = "10000000-0000-4000-8000-000000000002";
const thread = {
  id,
  workspace_id: "workspace-a",
  title: "New chat",
  version: 1,
  changed: true,
};
const post = (data: unknown) => Response.json({ data }, { status: 202 });
const message = (text = "First", intent = "general") => ({
  changed: true,
  message: {
    id: "10000000-0000-4000-8000-000000000003",
    role: "user",
    text,
    intent,
    workspace_id: "workspace-a",
    thread_id: id,
    sequence: "1",
    request_id: "10000000-0000-4000-8000-000000000004",
  },
  request: {
    id: "10000000-0000-4000-8000-000000000004",
    state: "unavailable",
    error_code: "RUNNER_UNAVAILABLE",
  },
});
const createPath = "/api/planning/threads?workspaceId=workspace-a";
const sendPath = `/api/planning/threads/${id}/messages?workspaceId=workspace-a`;
const api = vi.fn<typeof fetch>();
const key = (i: number) =>
  new Headers(api.mock.calls[i]?.[1]?.headers).get("Idempotency-Key");
const input = () =>
  screen.getByRole("textbox", { name: "Message Guido" }) as HTMLTextAreaElement;
const type = (value: string) =>
  fireEvent.change(input(), { target: { value } });
const tap = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const enter = () => fireEvent.keyDown(input(), { key: "Enter" });
const retry = () =>
  screen.findByRole("button", { name: "Retry exact send" }, { timeout: 500 });
function start(text = "First") {
  vi.stubGlobal("fetch", api);
  const view = render(<Composer large />);
  type(text);
  return view;
}
afterEach(() => {
  cleanup();
  api.mockReset();
  route.replace.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.assign(route, {
    session: "session-a",
    path: "/home",
    actor: "actor-a",
    workspace: "workspace-a",
    role: "owner",
    generation: 1,
    currentGeneration: 1,
  });
});
it.each(["😀".repeat(4096), '"'.repeat(9000)])(
  "checks the encoded body before creating a chat (%#)",
  async (text) => {
    api.mockResolvedValueOnce(post(thread));
    start(text);
    enter();
    await screen.findByText(/16 KiB/);
    expect(api).not.toHaveBeenCalled();
    expect(input().value).toBe(text);
    expect(input().disabled).toBe(false);
  },
);
it("separates a lost thread reply from a lost message reply and accepts a saved unavailable result", async () => {
  api
    .mockRejectedValueOnce(Error("Connection closed"))
    .mockResolvedValueOnce(post({ ...thread, changed: false }))
    .mockRejectedValueOnce(Error("Reply lost"))
    .mockResolvedValueOnce(
      post({ ...message("First", "campaign"), changed: false }),
    );
  start(" First ");
  tap("Campaign");
  enter();
  fireEvent.click(await retry());
  await waitFor(() => expect(api).toHaveBeenCalledTimes(3));
  expect(route.replace).not.toHaveBeenCalled();
  fireEvent.click(await retry());
  await waitFor(() =>
    expect(route.replace).toHaveBeenCalledWith(`/home/planning/${id}`),
  );
  expect(api.mock.calls.map(([path]) => path)).toEqual([
    createPath,
    createPath,
    sendPath,
    sendPath,
  ]);
  expect(key(0)).toBeTruthy();
  expect(key(2)).toBeTruthy();
  expect(key(1)).toBe(key(0));
  expect(key(3)).toBe(key(2));
  expect(key(2)).not.toBe(key(1));
  expect(api.mock.calls[2][1]?.body).toBe(
    JSON.stringify({ text: "First", intent: "campaign" }),
  );
  expect(api.mock.calls[3][1]?.body).toBe(api.mock.calls[2][1]?.body);
});
it("guards IME, Shift+Enter and duplicate submits and freezes the submitted intent while waiting", async () => {
  const held = Promise.withResolvers<Response>();
  api
    .mockReturnValueOnce(held.promise)
    .mockResolvedValueOnce(post(message("First", "campaign")));
  start();
  tap("Campaign");
  fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
  fireEvent.keyDown(input(), { key: "Enter", isComposing: true });
  expect(api).not.toHaveBeenCalled();
  enter();
  enter();
  expect(api).toHaveBeenCalledTimes(1);
  expect(input().disabled).toBe(true);
  for (const name of [
    "Campaign",
    "Image",
    "Remove campaign intent",
    "Video",
    "Script",
  ]) {
    expect(
      (screen.getByRole("button", { name }) as HTMLButtonElement).disabled,
    ).toBe(true);
  }
  await act(async () => held.resolve(post(thread)));
  expect(api).toHaveBeenCalledTimes(2);
  expect(route.replace).toHaveBeenCalledOnce();
});
it("requires a deliberate new command to edit an uncertain message and preserves the verified thread", async () => {
  api
    .mockResolvedValueOnce(post(thread))
    .mockRejectedValueOnce(Error("Reply lost"))
    .mockResolvedValueOnce(post(message("Changed", "script")));
  start();
  enter();
  await retry();
  expect(input().value).toBe("First");
  expect(input().disabled).toBe(true);
  enter();
  expect(api).toHaveBeenCalledTimes(2);
  tap("Edit as a new message");
  type("Changed");
  tap("Script");
  enter();
  await waitFor(() => expect(route.replace).toHaveBeenCalledOnce());
  expect(api.mock.calls.map(([path]) => path)).toEqual([
    createPath,
    sendPath,
    sendPath,
  ]);
  expect(key(2)).not.toBe(key(1));
});
it("lets a rejected request be corrected with a fresh command", async () => {
  api
    .mockResolvedValueOnce(post(thread))
    .mockResolvedValueOnce(
      Response.json(
        { error: { code: "INVALID_INPUT", message: "Shorten it." } },
        { status: 422 },
      ),
    )
    .mockResolvedValueOnce(post(message("Second")));
  start();
  tap("Send");
  await screen.findByText("Shorten it.");
  expect(input().value).toBe("First");
  expect(input().disabled).toBe(false);
  type("Second");
  tap("Send");
  await waitFor(() => expect(route.replace).toHaveBeenCalledOnce());
  expect(key(2)).not.toBe(key(1));
  expect(api.mock.calls[2][0]).toBe(sendPath);
});
it.each([
  "session",
  "path",
  "actor",
  "workspace",
  "generation",
  "role",
  "unmount",
  "current",
] as const)("drops a late thread receipt after %s changes", async (change) => {
  const held = Promise.withResolvers<Response>();
  api.mockReturnValueOnce(held.promise).mockResolvedValueOnce(post(message()));
  const view = start();
  enter();
  if (change === "unmount") view.unmount();
  else if (change === "current") route.currentGeneration++;
  else {
    if (change === "generation") route.currentGeneration = ++route.generation;
    else route[change] = "replacement";
    view.rerender(<Composer large />);
    expect(input().value).toBe("");
  }
  await act(async () => held.resolve(post(thread)));
  expect(api).toHaveBeenCalledTimes(1);
  expect(route.replace).not.toHaveBeenCalled();
});
it("drops a late confirmed send after a session change", async () => {
  const held = Promise.withResolvers<Response>();
  api.mockResolvedValueOnce(post(thread)).mockReturnValueOnce(held.promise);
  const view = start();
  enter();
  await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
  route.session = "session-b";
  view.rerender(<Composer large />);
  type("Other");
  await act(async () => held.resolve(post(message())));
  expect(input().value).toBe("Other");
  expect(route.replace).not.toHaveBeenCalled();
});
it.each([
  { ...thread, workspace_id: "other" },
  { ...thread, id: "../wrong" },
  { id },
])("refuses misbound creation receipts (%#)", async (value) => {
  api.mockResolvedValueOnce(post(value)).mockResolvedValueOnce(post(message()));
  start();
  enter();
  await retry();
  expect(api).toHaveBeenCalledTimes(1);
  expect(route.replace).not.toHaveBeenCalled();
});
it.each([
  "text",
  "intent",
  "workspace_id",
  "request_id",
  "thread_id",
  "role",
] as const)(
  "keeps the original command until the server confirms the exact %s",
  async (field) => {
    const wrong = message();
    wrong.message[field] = "other";
    api
      .mockResolvedValueOnce(post(thread))
      .mockResolvedValueOnce(post(wrong))
      .mockResolvedValueOnce(post(message()));
    start();
    enter();
    fireEvent.click(await retry());
    await waitFor(() => expect(route.replace).toHaveBeenCalledOnce());
    expect(key(2)).toBe(key(1));
  },
);
it("does not replay beyond the ordinary 24 hour receipt window", async () => {
  const now = Date.now();
  const time = vi.spyOn(Date, "now").mockReturnValue(now);
  api
    .mockResolvedValueOnce(post(thread))
    .mockRejectedValueOnce(Error("Lost reply"));
  start();
  enter();
  const button = await retry();
  time.mockReturnValue(now + 86_400_000);
  fireEvent.click(button);
  expect(api).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/retry window/i)).toBeTruthy();
});
it("accepts a body of exactly 16 KiB and routes to the returned thread", async () => {
  const text = "é".repeat(8176);
  const bytes = new TextEncoder().encode(
    JSON.stringify({ text, intent: "general" }),
  ).length;
  const exact = text + "x".repeat(16384 - bytes);
  api
    .mockResolvedValueOnce(post(thread))
    .mockResolvedValueOnce(post(message(exact)));
  start(exact);
  enter();
  await waitFor(() => expect(route.replace).toHaveBeenCalledOnce());
  expect(
    new TextEncoder().encode(String(api.mock.calls[1][1]?.body)).length,
  ).toBe(16384);
});
it("does not let a failed history refresh convert a saved message into a resend", async () => {
  api.mockResolvedValueOnce(post(message()));
  vi.stubGlobal("fetch", api);
  render(
    <Composer
      threadId={id}
      onAccepted={async () => {
        throw Error("History error");
      }}
    />,
  );
  type("First");
  enter();
  await screen.findByText(/Message saved/);
  expect(input().value).toBe("");
  expect(api).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: "Retry exact send" })).toBeNull();
  expect(route.replace).not.toHaveBeenCalled();
});
it("never turns a rejected retry into an automatic new submission", async () => {
  api
    .mockResolvedValueOnce(post(thread))
    .mockRejectedValueOnce(Error("Lost response"))
    .mockResolvedValueOnce(
      Response.json(
        { error: { code: "RATE_LIMITED", message: "Wait." } },
        { status: 429 },
      ),
    )
    .mockResolvedValueOnce(post({ ...message(), changed: false }));
  start();
  enter();
  fireEvent.click(await retry());
  await waitFor(() => expect(api).toHaveBeenCalledTimes(3));
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: "Retry exact send",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  expect(input().disabled).toBe(true);
  tap("Retry exact send");
  await waitFor(() => expect(route.replace).toHaveBeenCalledOnce());
  expect(key(3)).toBe(key(2));
  expect(key(2)).toBe(key(1));
});
it("fences navigation after awaiting the accepted callback", async () => {
  const callback = Promise.withResolvers<void>();
  const accepted = vi.fn(() => callback.promise);
  api
    .mockResolvedValueOnce(post(thread))
    .mockResolvedValueOnce(post(message()));
  vi.stubGlobal("fetch", api);
  const view = render(<Composer large onAccepted={accepted} />);
  type("First");
  enter();
  await waitFor(() => expect(accepted).toHaveBeenCalledOnce());
  view.unmount();
  await act(async () => callback.resolve());
  expect(route.replace).not.toHaveBeenCalled();
});

it.each([403, 404, 422, 429])(
  "unlocks a first denied message (%i) after recovering thread creation",
  async (status) => {
    api
      .mockRejectedValueOnce(Error("Lost thread reply"))
      .mockResolvedValueOnce(post({ ...thread, changed: false }))
      .mockResolvedValueOnce(
        Response.json(
          {
            error: {
              code: status === 429 ? "RATE_LIMITED" : "INVALID_INPUT",
              message: "Please try later.",
            },
          },
          { status },
        ),
      )
      .mockResolvedValueOnce(post(message("Another day")));
    start();
    enter();
    fireEvent.click(await retry());
    await waitFor(() => expect(api).toHaveBeenCalledTimes(3));
    expect(await screen.findByText("Please try later.")).toBeTruthy();
    expect(input().disabled).toBe(false);
    expect(
      screen.queryByRole("button", { name: "Retry exact send" }),
    ).toBeNull();
    type("Another day");
    enter();
    await waitFor(() => expect(route.replace).toHaveBeenCalledOnce());
    expect(api.mock.calls.map(([path]) => path)).toEqual([
      createPath,
      createPath,
      sendPath,
      sendPath,
    ]);
    expect(key(1)).toBe(key(0));
    expect(key(3)).not.toBe(key(2));
  },
);
it("rechecks an existing thread after a lost reply without discarding the exact key", async () => {
  const refresh = vi.fn(async () => {});
  api
    .mockRejectedValueOnce(Error("Lost send"))
    .mockResolvedValueOnce(post({ ...message(), changed: false }));
  vi.stubGlobal("fetch", api);
  render(<Composer threadId={id} onAccepted={refresh} />);
  type("First");
  enter();
  await retry();
  expect(screen.queryByRole("link", { name: "Review saved chat" })).toBeNull();
  tap("Review saved chat");
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(input().value).toBe("First");
  expect(api).toHaveBeenCalledTimes(1);
  tap("Retry exact send");
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  expect(key(1)).toBe(key(0));
  expect(input().value).toBe("");
});

const mediaId = "30000000-0000-4000-8000-000000000001";
const readyMedia = {
  id: mediaId,
  version: 4,
  status: "ready" as const,
  context: "library",
  mediaType: "image",
  mimeType: "image/png",
  bytes: 128,
  width: 320,
  height: 240,
  durationMs: null,
};
it.each([true, false])(
  "picks and saves exact Creative media in the mounted composer large=%s",
  async (large) => {
    api.mockImplementation(async (path, init) => {
      if (String(path).includes("/creative/media?"))
        return post({ media: [readyMedia], nextCursor: null });
      if (String(path) === createPath) return post(thread);
      if (String(path) === sendPath) {
        const body = JSON.parse(String(init?.body));
        return post({
          ...message(body.text, body.intent),
          request: {
            id: message().request.id,
            state: "unavailable",
            error_code: "MEDIA_CONTEXT_UNAVAILABLE",
          },
          message: {
            ...message(body.text, body.intent).message,
            media: [
              {
                id: mediaId,
                version: 4,
                status: "ready",
                mediaType: "image",
                mimeType: "image/png",
                bytes: 128,
              },
            ],
          },
        });
      }
      throw Error(`Unexpected ${path}`);
    });
    vi.stubGlobal("fetch", api);
    render(<Composer large={large} threadId={large ? null : id} />);
    type("Keep this exact image");
    tap("Attach saved media");
    await screen.findByRole("button", { name: `Select ${mediaId} version 4` });
    tap(`Select ${mediaId} version 4`);
    tap("Done choosing media");
    enter();
    await waitFor(() =>
      expect(
        api.mock.calls.some(
          ([path, init]) =>
            String(path) === sendPath && init?.method === "POST",
        ),
      ).toBe(true),
    );
    const sent = api.mock.calls.find(
      ([path, init]) => String(path) === sendPath && init?.method === "POST",
    );
    expect(JSON.parse(String(sent?.[1]?.body))).toEqual({
      text: "Keep this exact image",
      intent: "general",
      mediaRefs: [{ id: mediaId, version: 4 }],
    });
  },
);
function mediaFixture(overrides: Record<string, unknown> = {}) {
  return { ...readyMedia, ...overrides };
}
function mediaReceipt(
  refs: Array<{ id: string; version: number }>,
  unavailable = false,
) {
  const result = message("First");
  return {
    ...result,
    request: {
      ...result.request,
      state: "unavailable",
      error_code: "MEDIA_CONTEXT_UNAVAILABLE",
    },
    message: {
      ...result.message,
      media: refs.map((ref) =>
        unavailable
          ? { ...ref, status: "unavailable" }
          : {
              ...ref,
              status: "ready",
              mediaType: "image",
              mimeType: "image/png",
              bytes: 128,
            },
      ),
    },
  };
}
const sends = () =>
  api.mock.calls.filter(
    ([path, init]) => String(path) === sendPath && init?.method === "POST",
  );
async function choose() {
  tap("Attach saved media");
  await screen.findByRole("button", { name: `Select ${mediaId} version 4` });
  tap(`Select ${mediaId} version 4`);
  tap("Done choosing media");
}
it("keeps exact media key/body after loss and accepts a current unavailable replay without text execution", async () => {
  let attempts = 0;
  api.mockImplementation(async (path, init) => {
    if (String(path).includes("/creative/media?"))
      return post({ media: [readyMedia], nextCursor: null });
    if (String(path) === sendPath) {
      attempts++;
      if (attempts === 1) throw Error("lost after commit");
      const body = JSON.parse(String(init?.body));
      return post({ ...mediaReceipt(body.mediaRefs, true), changed: false });
    }
    throw Error(`Unexpected ${path}`);
  });
  vi.stubGlobal("fetch", api);
  render(<Composer threadId={id} />);
  type("First");
  await choose();
  enter();
  await retry();
  expect(input().disabled).toBe(true);
  expect(
    screen.getByRole("button", { name: "Attach saved media" }),
  ).toHaveProperty("disabled", true);
  tap("Retry exact send");
  await waitFor(() => expect(input().value).toBe(""));
  expect(sends()).toHaveLength(2);
  expect(sends()[1][1]?.body).toBe(sends()[0][1]?.body);
  expect(new Headers(sends()[1][1]?.headers).get("Idempotency-Key")).toBe(
    new Headers(sends()[0][1]?.headers).get("Idempotency-Key"),
  );
  expect(
    api.mock.calls.some(([path]) => String(path).includes("/requests/")),
  ).toBe(false);
});
it("keeps ordered page-two selections through refresh, visible paging errors and retry", async () => {
  const second = "30000000-0000-4000-8000-000000000002";
  let fail = true,
    firstReads = 0;
  api.mockImplementation(async (path, init) => {
    if (String(path).includes("/creative/media?")) {
      if (String(path).includes("cursor=")) {
        if (fail) throw Error("private storage error");
        return post({
          media: [mediaFixture({ id: second, version: 8 })],
          nextCursor: null,
        });
      }
      firstReads++;
      return post({ media: [readyMedia], nextCursor: "next-page" });
    }
    if (String(path) === sendPath)
      return post(mediaReceipt(JSON.parse(String(init?.body)).mediaRefs));
    throw Error(`Unexpected ${path}`);
  });
  vi.stubGlobal("fetch", api);
  render(<Composer threadId={id} />);
  type("First");
  tap("Attach saved media");
  await screen.findByRole("button", { name: `Select ${mediaId} version 4` });
  tap("Load more saved media");
  await screen.findByRole("button", { name: "Retry saved media page" });
  expect(screen.getByRole("dialog").textContent).toContain(
    "Saved media could not be read",
  );
  fail = false;
  tap("Retry saved media page");
  await screen.findByRole("button", { name: `Select ${second} version 8` });
  tap(`Select ${second} version 8`);
  tap(`Select ${mediaId} version 4`);
  tap("Refresh saved media");
  await waitFor(() => expect(firstReads).toBe(2));
  await screen.findByRole("button", { name: "Load more saved media" });
  tap(`Move ${mediaId} earlier`);
  tap("Done choosing media");
  enter();
  await waitFor(() => expect(sends()).toHaveLength(1));
  expect(JSON.parse(String(sends()[0][1]?.body)).mediaRefs).toEqual([
    { id: mediaId, version: 4 },
    { id: second, version: 8 },
  ]);
  expect(screen.queryByText("private storage error")).toBeNull();
});
it("caps ten unique selections with visible feedback and explicit removal", async () => {
  const rows = Array.from({ length: 11 }, (_, i) =>
    mediaFixture({
      id: `30000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    }),
  );
  api.mockResolvedValue(post({ media: rows, nextCursor: null }));
  vi.stubGlobal("fetch", api);
  render(<Composer large />);
  tap("Attach saved media");
  await screen.findByRole("button", { name: `Select ${mediaId} version 4` });
  for (const row of rows) tap(`Select ${row.id} version 4`);
  expect(screen.getByText(/At most ten different/)).toBeTruthy();
  expect(
    screen.getAllByRole("button", { name: /^Remove .* version 4$/ }),
  ).toHaveLength(10);
  expect(
    screen.getByRole("button", { name: `Selected ${mediaId} version 4` }),
  ).toHaveProperty("disabled", true);
  tap(`Remove ${mediaId} version 4`);
  tap(`Select ${rows[10].id} version 4`);
  expect(
    screen.getAllByRole("button", { name: /^Remove .* version 4$/ }),
  ).toHaveLength(10);
  expect(sends()).toHaveLength(0);
});
it("has a complete first-page retry without discarding composer text", async () => {
  let fail = true;
  api.mockImplementation(async () => {
    if (fail) throw Error("diagnostic private");
    return post({ media: [readyMedia], nextCursor: null });
  });
  vi.stubGlobal("fetch", api);
  render(<Composer large />);
  type("Unsent words");
  tap("Attach saved media");
  await screen.findByRole("button", { name: "Retry saved media list" });
  expect(input().value).toBe("Unsent words");
  fail = false;
  tap("Retry saved media list");
  await screen.findByRole("button", { name: `Select ${mediaId} version 4` });
  expect(screen.queryByText("diagnostic private")).toBeNull();
  expect(sends()).toHaveLength(0);
});
it.each([
  { context: "generated_output" },
  { context: "pronunciation_audio" },
  { context: "ai_reference", mimeType: "video/mp4", durationMs: 1000 },
  { mimeType: "audio/mpeg" },
  { bytes: 10485761 },
  { width: 4097 },
  { height: null },
  { mimeType: "video/mp4", durationMs: null },
  { mimeType: "video/mp4", durationMs: 180001 },
])("does not select a known incompatible file %j", async (patch) => {
  api.mockResolvedValue(
    post({ media: [mediaFixture(patch)], nextCursor: null }),
  );
  vi.stubGlobal("fetch", api);
  render(<Composer large />);
  tap("Attach saved media");
  const button = await screen.findByRole("button", {
    name: `Select ${mediaId} version 4`,
  });
  expect(button).toHaveProperty("disabled", true);
  expect(mediaChoiceProblem(mediaFixture(patch))).not.toBe("");
  expect(sends()).toHaveLength(0);
});
it.each(
  [
    [],
    [
      {
        id: mediaId,
        version: 4,
        status: "ready",
        mediaType: "video",
        mimeType: "image/png",
        bytes: 1,
      },
    ],
    [{ id: mediaId, version: 0, status: "unavailable" }],
    [
      {
        id: mediaId,
        version: 4,
        status: "ready",
        mediaType: "image",
        mimeType: "https://private.invalid",
        bytes: 1,
      },
    ],
  ].map((value) => [value]),
)("rejects unsupported saved projection %j", (value) => {
  expect(parseMessageMedia(value)).toBeNull();
});
it("blocks malformed acknowledgement rather than dropping selected exact refs", async () => {
  api.mockImplementation(async (path) =>
    String(path).includes("/creative/media?")
      ? post({ media: [readyMedia], nextCursor: null })
      : post(mediaReceipt([{ id: mediaId, version: 5 }])),
  );
  vi.stubGlobal("fetch", api);
  render(<Composer threadId={id} />);
  type("First");
  await choose();
  enter();
  await retry();
  expect(input().value).toBe("First");
  expect(screen.getByText(/1 of 10 exact saved versions/)).toBeTruthy();
  expect(sends()).toHaveLength(1);
});
it("only opens a protected exact preview deliberately and retries it without sending", async () => {
  api.mockResolvedValue(post({ media: [readyMedia], nextCursor: null }));
  vi.stubGlobal("fetch", api);
  render(<Composer large />);
  await choose();
  expect(screen.queryByRole("img")).toBeNull();
  tap(`Preview ${mediaId} version 4`);
  const expected = `/api/workspaces/workspace-a/creative/media/${mediaId}/preview?version=4`;
  expect(screen.getByRole("img").getAttribute("src")).toBe(expected);
  fireEvent.error(screen.getByRole("img"));
  expect(screen.queryByRole("img")).toBeNull();
  tap(`Retry preview ${mediaId} version 4`);
  expect(screen.getByRole("img").getAttribute("src")).toBe(expected);
  expect(sends()).toHaveLength(0);
});
it("counts selected references in the actual UTF-8 send limit before creating a chat", async () => {
  api.mockResolvedValue(post({ media: [readyMedia], nextCursor: null }));
  vi.stubGlobal("fetch", api);
  render(<Composer large />);
  await choose();
  const text = "x".repeat(15000) + "é".repeat(650);
  expect(
    new TextEncoder().encode(JSON.stringify({ text, intent: "general" }))
      .byteLength,
  ).toBeLessThanOrEqual(16384);
  type(text);
  enter();
  await screen.findByText(/larger than the 16 KiB limit/);
  expect(api.mock.calls.some(([, init]) => init?.method === "POST")).toBe(
    false,
  );
  expect(input().value).toBe(text);
});
it.each(["actor", "workspace", "role", "session"] as const)(
  "does not apply a held picker page after %s changes",
  async (field) => {
    let resolve: (response: Response) => void = () => {
      throw Error("not started");
    };
    api.mockImplementation(
      () =>
        new Promise<Response>((yes) => {
          resolve = yes;
        }),
    );
    vi.stubGlobal("fetch", api);
    const view = render(<Composer large />);
    tap("Attach saved media");
    await waitFor(() => expect(api).toHaveBeenCalledOnce());
    route[field] = field === "role" ? "member" : `${field}-b`;
    route.generation = 2;
    route.currentGeneration = 2;
    view.rerender(<Composer large />);
    await act(async () =>
      resolve(post({ media: [readyMedia], nextCursor: null })),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.queryByRole("button", { name: `Select ${mediaId} version 4` }),
    ).toBeNull();
    expect(sends()).toHaveLength(0);
  },
);
it("rejects a malformed list page rather than silently offering partial choices", async () => {
  api.mockResolvedValue(
    post({
      media: [readyMedia, { ...readyMedia, id: "not-media" }],
      nextCursor: null,
    }),
  );
  vi.stubGlobal("fetch", api);
  render(<Composer large />);
  tap("Attach saved media");
  await screen.findByRole("button", { name: "Retry saved media list" });
  expect(
    screen.queryByRole("button", { name: `Select ${mediaId} version 4` }),
  ).toBeNull();
  expect(sends()).toHaveLength(0);
});

it("P18 accepts an old unavailable null-version link without inferring a current version", () => {
  const unavailable = { id: mediaId, version: null, status: "unavailable" };
  expect(parseMessageMedia([{ ...unavailable, version: 4 }])).toEqual([
    { ...unavailable, version: 4 },
  ]);
  expect(
    parseMessageMedia([
      {
        ...unavailable,
        status: "ready",
        mediaType: "image",
        mimeType: "image/png",
        bytes: 128,
      },
    ]),
  ).toBeNull();
  expect(parseMessageMedia([unavailable])).toEqual([unavailable]);
});
it.each([
  "null version",
  "missing",
  "contradictory receipt",
  "wrong id",
  "wrong state",
  "duplicate",
] as const)(
  "P18 withholds confirmation for %s on a new attachment",
  async (scenario) => {
    const result = mediaReceipt([{ id: mediaId, version: 4 }], true);
    const receipt = result.message as Record<string, unknown>;
    if (scenario === "null version")
      receipt.media = [{ id: mediaId, version: null, status: "unavailable" }];
    if (scenario === "missing") delete receipt.media;
    if (scenario === "contradictory receipt")
      result.request.error_code = "OTHER";
    if (scenario === "wrong id")
      receipt.request_id = "30000000-0000-4000-8000-000000000012";
    if (scenario === "wrong state") result.request.state = "queued";
    if (scenario === "duplicate")
      receipt.media = [...result.message.media, ...result.message.media];
    api.mockImplementation(async (path) =>
      String(path).includes("/creative/media?")
        ? post({ media: [readyMedia], nextCursor: null })
        : post(result),
    );
    vi.stubGlobal("fetch", api);
    render(<Composer threadId={id} />);
    type("First");
    await choose();
    enter();
    await retry();
    expect(input().value).toBe("First");
    expect(screen.getByText(/1 of 10 exact saved versions/)).toBeTruthy();
    expect(sends()).toHaveLength(1);
  },
);
