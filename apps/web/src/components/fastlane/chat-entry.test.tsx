// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Composer, PersonalGuido, RecentChats } from "./chat";
import { migrateBrowserChats } from "./chat-client";
import { chatScope } from "./chat-storage";

const h = vi.hoisted(() => ({
  session: "session-a",
  user: "clerk-a",
  push: vi.fn(),
  fetch: vi.fn(),
  state: {
    status: "ready",
    actor: { id: "actor-a" },
    selectedWorkspace: {
      id: "workspace-a",
      name: "Shared name",
      role: "owner",
    },
    generation: 1,
    current: () => h.state,
  },
}));
vi.mock("@clerk/nextjs", () => ({
  useUser: () => ({ user: { id: h.user }, isLoaded: true }),
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    userId: h.user,
    sessionId: h.session,
  }),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => h.state,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));
vi.mock("./relay-usage", () => ({ RelayUsage: () => null }));
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const response = (value: unknown) =>
  new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json" },
  });
beforeEach(() => {
  h.session = "session-a";
  h.user = "clerk-a";
  h.state = {
    status: "ready",
    actor: { id: "actor-a" },
    selectedWorkspace: {
      id: "workspace-a",
      name: "Shared name",
      role: "owner",
    },
    generation: 1,
    current: () => h.state,
  };
  h.push.mockReset();
  h.fetch.mockReset();
  vi.stubGlobal("fetch", h.fetch);
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});
it.each(["workspace", "session", "actor"])(
  "does not navigate after an old personal create resolves across %s",
  async (change) => {
    const post = deferred<Response>();
    h.fetch.mockImplementation(() => post.promise);
    const view = render(<Composer workspace="Shared name" />);
    fireEvent.change(screen.getByRole("textbox", { name: "Message Guido" }), {
      target: { value: "Private personal prompt" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(h.fetch).toHaveBeenCalledTimes(1));
    if (change === "session") h.session = "session-b";
    else if (change === "actor") {
      h.user = "clerk-b";
      h.state = { ...h.state, actor: { id: "actor-b" } };
    } else
      h.state = {
        ...h.state,
        generation: 2,
        selectedWorkspace: { ...h.state.selectedWorkspace, id: "workspace-b" },
      };
    view.rerender(<Composer workspace="Shared name" />);
    await act(async () =>
      post.resolve(
        response({
          id: crypto.randomUUID(),
          title: "Private",
          messages: [],
          version: 1,
          busy: false,
          updatedAt: 1,
        }),
      ),
    );
    expect(h.push).not.toHaveBeenCalled();
    expect(
      screen.getByRole("textbox", { name: "Message Guido" }),
    ).toHaveProperty("value", "");
  },
);
it("does not finish stale personal history imports or mark them imported after a scope change", async () => {
  const first = deferred<Response>();
  h.fetch
    .mockImplementationOnce(() => first.promise)
    .mockResolvedValue(response({}));
  const user = `migration-${crypto.randomUUID()}`;
  const scope = chatScope(user, "Shared name");
  const chats = [1, 2].map((n) => ({
    id: crypto.randomUUID(),
    title: `Private ${n}`,
    messages: [],
    updatedAt: n,
  }));
  localStorage.setItem(scope, JSON.stringify(chats));
  let current = true;
  const importing = migrateBrowserChats(user, "Shared name", {
    key: "original-view",
    isCurrent: () => current,
  });
  const outcome = importing.catch((error: unknown) => error);
  await waitFor(() => expect(h.fetch).toHaveBeenCalledTimes(1));
  current = false;
  first.resolve(response({}));
  expect(await outcome).toMatchObject({ name: "AbortError" });
  expect(h.fetch).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem(`${scope}:imported:${chats[0].id}`)).toBeNull();
  expect(localStorage.getItem(scope)).toBe(JSON.stringify(chats));
});
it("ignores an old same-name personal list after the workspace identity changes", async () => {
  const old = deferred<Response>();
  let reads = 0;
  h.fetch.mockImplementation(async () =>
    ++reads === 1
      ? old.promise
      : response([
          {
            id: crypto.randomUUID(),
            title: "Current list",
            preview: "Current personal preview",
            updatedAt: 1,
            version: 1,
            busy: false,
          },
        ]),
  );
  const view = render(<RecentChats workspace="Shared name" />);
  await waitFor(() => expect(h.fetch).toHaveBeenCalledTimes(1));
  h.state = {
    ...h.state,
    generation: 2,
    selectedWorkspace: { ...h.state.selectedWorkspace, id: "workspace-b" },
  };
  view.rerender(<RecentChats workspace="Shared name" />);
  await screen.findByText("Current list");
  await act(async () =>
    old.resolve(
      response([
        {
          id: crypto.randomUUID(),
          title: "Old list",
          preview: "Old private preview",
          version: 1,
          busy: false,
          updatedAt: 1,
        },
      ]),
    ),
  );
  expect(screen.queryByText("Old list")).toBeNull();
  expect(screen.queryByText("Old private preview")).toBeNull();
});

it("keeps personal history and the explicit post-library create path separate from Planning", async () => {
  const id = crypto.randomUUID();
  h.fetch.mockImplementation(async (_input, init) =>
    init?.method === "POST"
      ? response({
          id,
          title: "Personal library",
          messages: [],
          version: 1,
          busy: false,
          updatedAt: 1,
        })
      : response([
          {
            id,
            title: "Historical personal chat",
            preview: "Personal saved text",
            version: 1,
            busy: false,
            updatedAt: 1,
          },
        ]),
  );
  render(<PersonalGuido workspace="Shared name" />);
  const history = await screen.findByRole("link", {
    name: /Historical personal chat/,
  });
  expect(history.getAttribute("href")).toBe(`/home/${id}`);
  expect(
    screen.getByText(/separate from workspace Planning chats/),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Post library" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Message Guido" }), {
    target: { value: "Find customer posts" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(h.push).toHaveBeenCalledWith(`/home/${id}`));
  const creates = h.fetch.mock.calls.filter(
    ([, init]) => init?.method === "POST",
  );
  expect(creates).toHaveLength(1);
  expect(JSON.parse(String(creates[0]?.[1]?.body))).toMatchObject({
    workspace: "Shared name",
    pending: "/posts Find customer posts",
  });
  expect(
    h.fetch.mock.calls.some(([path]) =>
      String(path).startsWith("/api/planning/"),
    ),
  ).toBe(false);
});
it("does not read or import personal histories during pending workspace selection", async () => {
  h.state = { ...h.state, status: "loading" };
  const read = vi.spyOn(Storage.prototype, "getItem");
  render(<PersonalGuido workspace="Shared name" />);
  await act(async () => {});
  expect(h.fetch).not.toHaveBeenCalled();
  expect(
    read.mock.calls.some(([key]) => String(key).startsWith("slowlane:chats:")),
  ).toBe(false);
  expect(screen.getByRole("textbox", { name: "Message Guido" })).toHaveProperty(
    "disabled",
    true,
  );
  read.mockRestore();
});
it("stops a personal migration before another import or list when its entry unmounts", async () => {
  const first = deferred<Response>();
  h.fetch
    .mockImplementationOnce(() => first.promise)
    .mockResolvedValue(response([]));
  const scope = chatScope(h.user, "Shared name");
  const chats = [1, 2].map((n) => ({
    id: crypto.randomUUID(),
    title: `Private ${n}`,
    messages: [],
    updatedAt: n,
  }));
  localStorage.setItem(scope, JSON.stringify(chats));
  const view = render(<RecentChats workspace="Shared name" />);
  await waitFor(() => expect(h.fetch).toHaveBeenCalledTimes(1));
  view.unmount();
  await act(async () => first.resolve(response({})));
  expect(h.fetch).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem(`${scope}:imported:${chats[0].id}`)).toBeNull();
});
it("ignores an old personal create failure after a session changes", async () => {
  const post = deferred<Response>();
  h.fetch.mockImplementation(() => post.promise);
  const view = render(<Composer workspace="Shared name" />);
  fireEvent.change(screen.getByRole("textbox", { name: "Message Guido" }), {
    target: { value: "Old session text" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  h.session = "session-b";
  view.rerender(<Composer workspace="Shared name" />);
  await act(async () => post.reject(Error("Private old-session error")));
  expect(screen.queryByText("Private old-session error")).toBeNull();
  expect(h.push).not.toHaveBeenCalled();
  expect(screen.getByRole("textbox", { name: "Message Guido" })).toHaveProperty(
    "value",
    "",
  );
});
