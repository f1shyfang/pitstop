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
import { createHistoryHandler } from "@/modules/chat/http";
import type { ChatRepository } from "@/modules/chat/repository";
import { ChatThread, Composer, PersonalGuido, RecentChats } from "./chat";
import { migrateBrowserChats } from "./chat-client";
import { chatScope } from "./chat-storage";

const h = vi.hoisted(() => ({
  session: "session-a",
  user: "clerk-a",
  authUser: undefined as string | undefined,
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
    userId: h.authUser ?? h.user,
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
  h.authUser = undefined;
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

const collection = "Shared name";
const sampleChat = (title: string) => ({
  id: crypto.randomUUID(),
  title,
  messages: [
    {
      id: "local-message",
      role: "user",
      parts: [{ type: "text", text: "Local profile text" }],
    },
  ],
  updatedAt: 1,
  version: 1,
  busy: false,
});
it.each([false, true])(
  "imports browser history only for an aligned Clerk profile, mismatched=%s",
  async (mismatch) => {
    h.user = `profile-${crypto.randomUUID()}`;
    h.authUser = mismatch ? `replacement-${crypto.randomUUID()}` : h.user;
    h.session = `auth-session-${crypto.randomUUID()}`;
    const saved = sampleChat("Local history");
    const key = chatScope(h.user, collection);
    localStorage.setItem(key, JSON.stringify([saved]));
    const create = vi.fn<ChatRepository["create"]>(async (_owner, data) => ({
      ...data,
      updatedAt: 3,
      version: 1,
      busy: false,
    }));
    const history = createHistoryHandler({
      user: async () => h.authUser ?? h.user,
      repository: () => ({ create, list: async () => [] }) as never,
    });
    h.fetch.mockImplementation((url: string, init?: RequestInit) =>
      history(new Request(`https://app.test${url}`, init)),
    );
    const view = render(<PersonalGuido workspace={collection} />);
    await act(async () => {});
    expect(create).toHaveBeenCalledTimes(mismatch ? 0 : 1);
    expect(localStorage.getItem(`${key}:imported:${saved.id}`)).toBe(
      mismatch ? null : "1",
    );
    if (mismatch) {
      expect(
        screen.getByRole("textbox", { name: "Message Guido" }),
      ).toHaveProperty("disabled", true);
      if (!h.authUser) throw Error("Missing active profile");
      h.user = h.authUser;
      view.rerender(<PersonalGuido workspace={collection} />);
      await act(async () => {});
      expect(
        screen.getByRole("textbox", { name: "Message Guido" }),
      ).toHaveProperty("disabled", false);
      expect(create).not.toHaveBeenCalled();
    }
  },
);
it.each([false, true])(
  "opens a newly created conversation across its history import handoff, held=%s",
  async (hold) => {
    h.user = `profile-${crypto.randomUUID()}`;
    const stored = sampleChat("Older local history"),
      created = sampleChat("Just created");
    const key = chatScope(h.user, collection);
    localStorage.setItem(key, JSON.stringify([stored]));
    const first = deferred<Response>();
    let imports = 0;
    h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        if (JSON.parse(String(init.body)).id === stored.id) {
          imports++;
          return hold && imports === 1 ? first.promise : response(stored);
        }
        return response(created);
      }
      if (url.includes(`/api/chats/${created.id}?`)) return response(created);
      return response([]);
    });
    Element.prototype.scrollIntoView = vi.fn();
    const view = render(<PersonalGuido workspace={collection} />);
    await waitFor(() => expect(imports).toBe(1));
    fireEvent.change(screen.getByRole("textbox", { name: "Message Guido" }), {
      target: { value: "My new personal chat" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(h.push).toHaveBeenCalledWith(`/home/${created.id}`),
    );
    view.rerender(<ChatThread id={created.id} workspace={collection} />);
    await act(async () => first.resolve(response(stored)));
    expect(await screen.findByText("Just created")).toBeTruthy();
    expect(screen.queryByText("Chat unavailable")).toBeNull();
    expect(
      h.fetch.mock.calls.filter(([url]) =>
        url.includes(`/api/chats/${created.id}?`),
      ),
    ).toHaveLength(1);
    expect(imports).toBe(hold ? 2 : 1);
    expect(localStorage.getItem(`${key}:imported:${stored.id}`)).toBe("1");
  },
);

it("releases settled migration ownership and imports only newly discovered local history", async () => {
  const user = `settled-${crypto.randomUUID()}`,
    key = chatScope(user, collection),
    guard = { key: "current-view", isCurrent: () => true };
  const first = sampleChat("First"),
    second = sampleChat("Second");
  localStorage.setItem(key, JSON.stringify([first]));
  h.fetch.mockImplementation(async () => response({}));
  await migrateBrowserChats(user, collection, guard);
  localStorage.setItem(key, JSON.stringify([first, second]));
  await migrateBrowserChats(user, collection, guard);
  expect(h.fetch).toHaveBeenCalledTimes(2);
  expect(
    h.fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)).id),
  ).toEqual([first.id, second.id]);
  expect(localStorage.getItem(`${key}:imported:${first.id}`)).toBe("1");
  expect(localStorage.getItem(`${key}:imported:${second.id}`)).toBe("1");
});
it("shares one bounded restart among concurrent current import successors", async () => {
  const user = `successors-${crypto.randomUUID()}`,
    key = chatScope(user, collection),
    chat = sampleChat("Local chat");
  localStorage.setItem(key, JSON.stringify([chat]));
  const first = deferred<Response>(),
    second = deferred<Response>();
  let originalCurrent = true;
  h.fetch
    .mockImplementationOnce(() => first.promise)
    .mockImplementationOnce(() => second.promise);
  const previous = migrateBrowserChats(user, collection, {
    key: "same-scope",
    isCurrent: () => originalCurrent,
  }).catch((error: unknown) => error);
  await waitFor(() => expect(h.fetch).toHaveBeenCalledTimes(1));
  originalCurrent = false;
  const current = { key: "same-scope", isCurrent: () => true };
  const a = migrateBrowserChats(user, collection, current),
    b = migrateBrowserChats(user, collection, current);
  first.resolve(response({}));
  await waitFor(() => expect(h.fetch).toHaveBeenCalledTimes(2));
  const c = migrateBrowserChats(user, collection, current);
  expect(await previous).toMatchObject({ name: "AbortError" });
  second.resolve(response({}));
  await Promise.all([a, b, c]);
  expect(h.fetch).toHaveBeenCalledTimes(2);
  expect(h.fetch.mock.calls[0][1]).toEqual(h.fetch.mock.calls[1][1]);
  expect(localStorage.getItem(`${key}:imported:${chat.id}`)).toBe("1");
});
it("does not restart an import when its successor also retires while awaiting the old owner", async () => {
  const user = `retired-${crypto.randomUUID()}`,
    key = chatScope(user, collection),
    chat = sampleChat("Private local chat");
  localStorage.setItem(key, JSON.stringify([chat]));
  const first = deferred<Response>();
  let originalCurrent = true,
    current = true;
  h.fetch.mockImplementationOnce(() => first.promise);
  const old = migrateBrowserChats(user, collection, {
    key: "same-scope",
    isCurrent: () => originalCurrent,
  }).catch((error: unknown) => error);
  await waitFor(() => expect(h.fetch).toHaveBeenCalledTimes(1));
  originalCurrent = false;
  const replacement = migrateBrowserChats(user, collection, {
    key: "same-scope",
    isCurrent: () => current,
  }).catch((error: unknown) => error);
  current = false;
  first.resolve(response({}));
  expect(await old).toMatchObject({ name: "AbortError" });
  expect(await replacement).toMatchObject({ name: "AbortError" });
  expect(h.fetch).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem(`${key}:imported:${chat.id}`)).toBeNull();
});
