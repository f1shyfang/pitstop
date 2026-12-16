"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  useWorkspace,
  type WorkspaceState,
} from "@/components/providers/workspace-provider";
import { PilotAccountStatus } from "@/modules/billing/client/PilotUsage";
import { IdentityWorkspaces } from "@/modules/identity/client/settings";
import { HomeSummary } from "@/modules/performance/client/HomeSummary";
import {
  idempotencyKey,
  usePlanningFetch,
  usePlanningWorkspace,
} from "@/modules/planning/client/api";
import { Brand } from "./brand";
import { ChatThread, RecentChats, Composer as RelayComposer } from "./chat";

import { Extras } from "./extras";
import { Settings } from "./settings";
import { Strategy } from "./strategy";
import { Studio } from "./studio";
import {
  Button,
  GuidoAvatar,
  Icon,
  Logo,
  Modal,
  PageHeader,
  useStored,
} from "./ui";
import { useDeviceTheme } from "./use-device-theme";

const toastScope = (state: WorkspaceState) =>
  JSON.stringify([
    state.status,
    state.actor?.id ?? null,
    state.selectedWorkspace?.id ?? null,
    state.generation,
  ]);

export default function Pitstop() {
  const path = usePathname();
  const identity = useWorkspace();
  const { dark, setDark, warning: themeWarning } = useDeviceTheme();
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [menu, setMenu] = useState("");
  const [storedChatTitle, setChatTitle] = useStored(
    "chatTitle",
    "Welcome to the new Pitstop",
  );
  const chatTitle =
    storedChatTitle === "Welcome to the new Fastlane"
      ? "Welcome to the new Pitstop"
      : storedChatTitle;
  const [mobile, setMobile] = useState(false);
  const [toast, setToast] = useState<{
    id: number;
    message: string;
    scope: string;
  } | null>(null);
  const toastSequence = useRef(0);
  const visibleToastScope = toastScope(identity);
  const previousToastScope = useRef(visibleToastScope);
  const notify = (message: string) =>
    setToast({
      id: ++toastSequence.current,
      message,
      scope: toastScope(identity.current()),
    });
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(
      () => setToast((current) => (current?.id === toast.id ? null : current)),
      4000,
    );
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    setMenu("");
    setMobile(false);
    document.getElementById("v2-main")?.scrollTo(0, 0);
    document.title = `${path === "/" || path === "/home" ? "Home" : path.split("/").filter(Boolean).pop()?.replaceAll("-", " ") || "Home"} · Pitstop`;
  }, [path]);
  useEffect(() => {
    if (previousToastScope.current === visibleToastScope) return;
    previousToastScope.current = visibleToastScope;
    setMenu("");
    setMobile(false);
  }, [visibleToastScope]);
  useEffect(() => {
    if (toast && toast.scope !== visibleToastScope) setToast(null);
  }, [toast, visibleToastScope]);
  const home = path === "/" || path === "/home";
  const thread = path.startsWith("/home/");
  const workspace = identity.selectedWorkspace?.name ?? "No workspace";
  const actorName =
    identity.actor?.displayName || identity.actor?.email || "Account";
  const signOut = () => identity.signOut();
  return (
    <div className={`app-shell ${dark ? "dark-theme" : ""}`}>
      <a className="skip-link" href="#v2-main">
        Skip to content
      </a>
      <button
        className="mobile-menu button"
        type="button"
        onClick={() => setMobile(!mobile)}
        aria-label="Open menu"
      >
        <Icon name="menu" />
      </button>
      {mobile && (
        <button
          className="sidebar-scrim"
          type="button"
          aria-label="Close menu"
          onClick={() => setMobile(false)}
        />
      )}
      <aside
        className={`sidebar ${mobile ? "visible" : ""}`}
        aria-label="Sidebar"
      >
        <div className="workspace-top">
          <Link href="/home">
            <Logo />
          </Link>
          <button
            className="button workspace-select"
            type="button"
            onClick={() => setMenu(menu === "workspace" ? "" : "workspace")}
            disabled={
              identity.status !== "ready" || !identity.workspaces.length
            }
          >
            {identity.status === "loading" ? "Loading workspaces…" : workspace}
            <Icon name="down" size={16} />
          </button>
        </div>
        {menu === "workspace" && (
          <div className="popover workspace-popover">
            <strong>Workspaces</strong>
            {identity.workspaces.map((w) => (
              <button
                type="button"
                key={w.id}
                disabled={
                  workspaceBusy || identity.selectedWorkspace?.id === w.id
                }
                onClick={async () => {
                  setWorkspaceBusy(true);
                  try {
                    await identity.selectWorkspace(w.id);
                    setMenu("");
                    notify(`Switched to ${w.name}`);
                  } catch (error) {
                    notify(
                      error instanceof Error
                        ? error.message
                        : "Workspace could not be changed.",
                    );
                  } finally {
                    setWorkspaceBusy(false);
                  }
                }}
              >
                {w.name}
                {w.id === identity.selectedWorkspace?.id && (
                  <Icon name="check" size={16} />
                )}
              </button>
            ))}
            <Link href="/settings/workspaces">
              Manage workspaces <Icon name="chevron" size={15} />
            </Link>
          </div>
        )}
        <nav className="main-nav" aria-label="Sections">
          {[
            ["Home", "home", "/home"],
            ["Strategy", "target", "/strategy"],
            ["Studio", "spark", "/studio"],
            ["Radar", "radar", "/radar"],
            ["Analytics", "chart", "/analytics"],
            ["Datasets", "library", "/datasets"],
          ].map(([label, icon, href]) => (
            <Link
              href={href}
              key={href}
              aria-current={
                path.startsWith(href) || (href === "/home" && home)
                  ? "page"
                  : undefined
              }
              className={`nav-link ${path.startsWith(href) || (href === "/home" && home) ? "active" : ""}`}
            >
              <Icon name={icon} />
              <span>{label}</span>
              {label === "Home" && (
                <span className="notification-dot">
                  • <span className="matrix">1</span>
                </span>
              )}
            </Link>
          ))}
        </nav>
        <Link className="new-chat" href="/home/new">
          <span className="plus-key">
            <GuidoAvatar size={30} />
          </span>
          <span>
            Start a chat with
            <br />
            Guido
          </span>
        </Link>
        <div className="recent">
          <span className="label">Recent chats</span>
          <RecentChats workspace={workspace} />
          <Link href="/home/welcome">
            <span>
              {chatTitle.length > 16
                ? `${chatTitle.slice(0, 16)}...`
                : chatTitle}{" "}
              <time className="matrix">10:11p</time>
            </span>
            <p>Hi Michael, I&apos;m Guido. Wel...</p>
          </Link>
          <button
            className="recent-more"
            type="button"
            aria-label="More for Welcome to the new Pitstop"
            onClick={() => setMenu(menu === "thread" ? "" : "thread")}
          >
            ···
          </button>
          {menu === "thread" && (
            <div className="popover">
              <button
                type="button"
                onClick={() => {
                  setMenu("");
                  navigator.clipboard
                    ?.writeText(`${window.location.origin}/home/welcome`)
                    .then(
                      () => notify("Chat link copied"),
                      () =>
                        notify(
                          "Unable to copy. Open the chat to copy its address.",
                        ),
                    );
                }}
              >
                Copy chat link
              </button>
              <button type="button" onClick={() => setMenu("rename")}>
                Rename
              </button>
            </div>
          )}
        </div>
        <div className="sidebar-bottom">
          <Link
            className={`button brand-link ${path.startsWith("/brand") ? "selected" : ""}`}
            href="/brand"
          >
            Brand
          </Link>
          <div className="sidebar-shortcuts">
            <Button href="/support">Support</Button>
          </div>
          <button
            className="button account-menu"
            type="button"
            onClick={() => setMenu(menu === "account" ? "" : "account")}
          >
            <span className="avatar">
              {(identity.actor?.displayName || identity.actor?.email || "?")
                .slice(0, 2)
                .toUpperCase()}
            </span>
            <span>
              <strong>{actorName}</strong>
              <small>{identity.actor?.email ?? ""}</small>
              <small>{workspace}</small>
              <PilotAccountStatus />
            </span>
            <Icon name={menu === "account" ? "down" : "up"} size={15} />
          </button>
          {menu === "account" && (
            <div className="popover account-popover">
              <Link href="/settings/pilot">Pilot usage</Link>
              <Link href="/settings">
                <Icon name="settings" size={18} /> Settings
              </Link>
              <button type="button" onClick={() => void signOut()}>
                Sign out
              </button>
            </div>
          )}
        </div>
      </aside>
      <main
        id="v2-main"
        className={`main-panel ${home ? "home-panel" : ""} ${thread ? "thread-panel" : ""} ${path.includes("/create/") || path.includes("influencers") ? "plain-panel" : ""}`}
      >
        {identity.status === "ready" &&
        identity.actor &&
        identity.selectedWorkspace ? (
          <>
            {themeWarning && (home || path === "/settings") && (
              <div className="inline-notice inline wrap">
                <span role="status">{themeWarning.message}</span>
                <Button onClick={themeWarning.retry}>
                  {themeWarning.action}
                </Button>
              </div>
            )}
            <WorkspaceContent
              key={`${identity.actor.id}:${identity.selectedWorkspace.id}:${identity.generation}`}
              path={path}
              workspace={identity.selectedWorkspace.name}
              dark={dark}
              setDark={setDark}
              notify={notify}
            />
          </>
        ) : identity.status === "ready" &&
          identity.actor &&
          path === "/home/new" ? (
          <section className="section-space">
            <h1>Set up your workspace</h1>
            <p>Create a workspace to start chatting with Guido.</p>
            <IdentityWorkspaces
              key={identity.actor.id}
              notify={notify}
              initialCreating
            />
          </section>
        ) : identity.status === "ready" &&
          identity.actor &&
          (path === "/settings/account" || path === "/settings/workspaces") ? (
          <Settings
            key={`${identity.actor.id}:no-workspace:${identity.generation}`}
            path={path}
            dark={dark}
            setDark={setDark}
            notify={notify}
          />
        ) : identity.status === "ready" && identity.actor ? (
          <section className="surface section-space">
            <h1>Choose a workspace</h1>
            <p>
              Your account is ready. Create a workspace or select one available
              to your account before opening workspace content.
            </p>
            <div className="modal-actions">
              <Button href="/settings/workspaces">Create a workspace</Button>
              <Button href="/settings/account">Account</Button>
            </div>
          </section>
        ) : identity.signOutFailure ? (
          <section className="surface section-space" role="alert">
            <h1>Sign out could not be completed.</h1>
            <p>
              Your workspace content remains cleared. Retry sign out or sign in
              again.
            </p>
            <div className="modal-actions">
              <Button
                disabled={identity.signOutPending}
                onClick={() => void identity.signOut()}
              >
                {identity.signOutPending ? "Signing out…" : "Retry sign out"}
              </Button>
              <Button href="/sign-in">Sign in</Button>
            </div>
          </section>
        ) : identity.status === "loading" ? (
          <p role="status">Loading your workspace…</p>
        ) : identity.status === "signed_out" ? (
          <section className="surface section-space">
            <h1>Sign in to continue</h1>
            <p>Your workspace content appears after your account is loaded.</p>
            <Button href="/sign-in">Sign in</Button>
            {identity.signOutPending && <p role="status">Signing out…</p>}
          </section>
        ) : (
          <section className="surface section-space" role="alert">
            <h1>Workspace identity could not be loaded.</h1>
            <p>Refresh to try again.</p>
            <Button onClick={() => void identity.refresh()}>Retry</Button>
          </section>
        )}
      </main>
      {toast && toast.scope === visibleToastScope && (
        <div className="toast" role="status">
          <Icon name="check" size={18} />
          {toast.message}
        </div>
      )}
      {identity.status === "error" && (
        <div className="toast" role="alert">
          Workspace identity could not be loaded. Refresh to try again.
          <button
            type="button"
            className="button"
            onClick={() => void identity.refresh()}
          >
            Retry
          </button>
        </div>
      )}
      {menu === "rename" && (
        <Modal title="Rename chat" onClose={() => setMenu("")}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setChatTitle(String(new FormData(e.currentTarget).get("title")));
              notify("Chat renamed locally");
              setMenu("");
            }}
          >
            <label>
              Chat name
              <input name="title" defaultValue={chatTitle} required />
            </label>
            <Button type="submit" className="dark">
              Save
            </Button>
          </form>
        </Modal>
      )}
    </div>
  );
}
function WorkspaceContent({
  path,
  workspace,
  dark,
  setDark,
  notify,
}: {
  path: string;
  workspace: string;
  dark: boolean;
  setDark: (value: boolean) => void;
  notify: (message: string) => void;
}) {
  const home = path === "/" || path === "/home";
  const thread = path.startsWith("/home/");
  if (home) return <Home workspace={workspace} dark={dark} setDark={setDark} />;
  if (path.startsWith("/home/planning/"))
    return (
      <Thread
        threadId={
          path.split("/")[3] === "new" ? null : (path.split("/")[3] ?? null)
        }
      />
    );
  if (thread)
    return <ChatThread id={path.split("/")[2]} workspace={workspace} />;
  if (path.startsWith("/studio")) return <Studio path={path} notify={notify} />;
  if (path.startsWith("/brand")) return <Brand path={path} notify={notify} />;
  if (path.startsWith("/strategy"))
    return <Strategy path={path} notify={notify} />;
  if (path.startsWith("/settings"))
    return (
      <Settings path={path} dark={dark} setDark={setDark} notify={notify} />
    );
  return <Extras path={path} notify={notify} />;
}
function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback;
}
function ThemeSwitch({
  dark,
  setDark,
}: {
  dark: boolean;
  setDark: (v: boolean) => void;
}) {
  return (
    <button
      className={`theme-toggle ${dark ? "is-dark" : ""}`}
      type="button"
      role="switch"
      aria-label="Light mode"
      aria-checked={!dark}
      onClick={() => setDark(!dark)}
    >
      <span className={dark ? "selected" : ""}>
        <Icon name="moon" size={18} />
      </span>
      <span className={!dark ? "selected" : ""}>
        <Icon name="sun" size={19} />
      </span>
    </button>
  );
}

export { ThemeSwitch };

function Home({
  workspace,
  dark,
  setDark,
}: {
  workspace: string;
  dark: boolean;
  setDark: (v: boolean) => void;
}) {
  const planningFetch = usePlanningFetch();
  const { generation } = usePlanningWorkspace();
  const generationRef = useRef(generation);
  const [goal, setGoal] = useState("");
  const [threads, setThreads] = useState<
    Array<{ id: string; title: string; updatedAt?: string }>
  >([]);
  const [reviewCount, setReviewCount] = useState<number | null>(null);
  const [goalError, setGoalError] = useState("");
  const [threadsError, setThreadsError] = useState("");
  const [queueError, setQueueError] = useState("");
  useEffect(() => {
    let active = true;
    if (generationRef.current !== generation) {
      generationRef.current = generation;
      setGoal("");
      setThreads([]);
      setReviewCount(null);
      setGoalError("");
      setThreadsError("");
      setQueueError("");
    }
    void Promise.allSettled([
      planningFetch<{ text: string } | null>("/api/planning/objective"),
      planningFetch<{ items: typeof threads }>("/api/planning/threads"),
      planningFetch<{ items: unknown[] }>("/api/planning/review-queue"),
    ]).then(([objective, threadPage, queue]) => {
      if (!active) return;
      if (objective.status === "fulfilled") {
        setGoal(objective.value?.text ?? "");
        setGoalError("");
      } else
        setGoalError(
          errorMessage(objective.reason, "Workspace goal could not load."),
        );
      if (threadPage.status === "fulfilled") {
        setThreads(threadPage.value.items);
        setThreadsError("");
      } else
        setThreadsError(
          errorMessage(threadPage.reason, "Recent chats could not load."),
        );
      if (queue.status === "fulfilled") {
        setReviewCount(queue.value.items.length);
        setQueueError("");
      } else
        setQueueError(
          errorMessage(queue.reason, "Review queue could not load."),
        );
    });
    return () => {
      active = false;
    };
  }, [generation, planningFetch]);
  return (
    <>
      <header className="home-header">
        <div>
          <h1>Home</h1>
          <p>
            <span className="goal-label">
              <i /> Goal
            </span>{" "}
            {goalError
              ? `Goal unavailable: ${goalError}`
              : goal || "No workspace goal saved yet."}
          </p>
        </div>
        <div className="home-header-right">
          <div className="clock-block">
            <strong>
              {new Date().toLocaleTimeString([], {
                hour: "numeric",
                minute: "2-digit",
              })}
            </strong>
            <small>
              {new Date().toLocaleDateString()} · {workspace}
            </small>
          </div>
          <Button href="/home/new">Ask Guido</Button>
          <ThemeSwitch dark={dark} setDark={setDark} />
        </div>
      </header>
      <div className="dashboard-grid">
        <section className="next-up">
          <div className="label orange">
            <span className="diamond" /> Needs review
          </div>
          <h2>
            {reviewCount === null
              ? queueError
                ? `Review queue unavailable: ${queueError}`
                : "Review queue unavailable"
              : reviewCount
                ? `${reviewCount} campaign brief${reviewCount === 1 ? "" : "s"} to review`
                : "No campaign briefs to review"}
          </h2>
          <p>
            Brief review is separate from approval. Planning does not schedule
            or publish from this page.
          </p>
          <Button href="/strategy">Open Strategy</Button>
        </section>
        <HomeSummary />
      </div>
      <section className="surface section-space">
        <div className="inline">
          <h2 className="label">Recent chats</h2>
          <Button href="/home/new">New chat</Button>
        </div>
        {threadsError ? (
          <p role="status">Recent chats unavailable: {threadsError}</p>
        ) : threads.length ? (
          threads.slice(0, 8).map((item) => (
            <Link
              className="info-row"
              href={`/home/planning/${item.id}`}
              key={item.id}
            >
              <strong>{item.title}</strong>
              <Icon name="chevron" size={18} />
            </Link>
          ))
        ) : (
          <p>No workspace chats yet.</p>
        )}
      </section>
      <div className="home-composer">
        <RelayComposer workspace={workspace} />
      </div>
    </>
  );
}

export function PaceDial() {
  const ticks = Array.from({ length: 25 }, (_, i) => {
    const a = Math.PI + (i * Math.PI) / 24;
    const major = i % 4 === 0;
    return (
      <line
        key={`tick-${a}`}
        x1={Number((200 + Math.cos(a) * (major ? 161 : 166)).toFixed(3))}
        y1={Number((193 + Math.sin(a) * (major ? 161 : 166)).toFixed(3))}
        x2={Number((200 + Math.cos(a) * 174).toFixed(3))}
        y2={Number((193 + Math.sin(a) * 174).toFixed(3))}
        stroke={major ? "#62615f" : "#aaa7a3"}
        strokeWidth={major ? 1.7 : 0.8}
      />
    );
  });
  return (
    <svg
      className="pace-dial"
      viewBox="0 0 400 215"
      role="img"
      aria-label="Pace: no views a day, Sun to Fri, on a dial from 0 to 100"
    >
      <defs>
        <radialGradient id="dial-warm">
          <stop offset="0" stopColor="#c8794e" stopOpacity=".22" />
          <stop offset="1" stopColor="#c8794e" stopOpacity="0" />
        </radialGradient>
        <pattern
          id="dial-dots"
          width="7"
          height="7"
          patternUnits="userSpaceOnUse"
        >
          <circle cx="3.5" cy="3.5" r="1" fill="#cbc6bd" opacity=".55" />
        </pattern>
        <filter id="needle-shadow">
          <feGaussianBlur stdDeviation="3" />
        </filter>
      </defs>
      <path d="M24 193a176 176 0 0 1 352 0" fill="none" stroke="#efedeb" />
      <path
        d="M49 193a151 151 0 0 1 302 0"
        fill="none"
        stroke="#e9e7e4"
        strokeWidth="4"
      />
      <path
        d="M91 193a109 109 0 0 1 218 0Z"
        fill="url(#dial-dots)"
        stroke="#dedbd7"
      />
      <ellipse cx="200" cy="173" rx="133" ry="62" fill="url(#dial-warm)" />
      {ticks}
      {[0, 20, 40, 60, 80, 100].map((n, i) => {
        const a = Math.PI + (i * Math.PI) / 5;
        return (
          <text
            key={n}
            x={Number((200 + Math.cos(a) * 193).toFixed(3))}
            y={Number((193 + Math.sin(a) * 193 + 4).toFixed(3))}
            textAnchor="middle"
            fill="#686561"
            fontFamily="DotGothic16"
            fontSize="13"
          >
            {n}
          </text>
        );
      })}
      <path
        d="M35 195h181"
        stroke="#bb5626"
        strokeWidth="5"
        filter="url(#needle-shadow)"
        opacity=".6"
      />
      <path
        d="M35 193h181"
        stroke="#bc5728"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <circle
        cx="200"
        cy="193"
        r="8"
        fill="#fffaf4"
        stroke="#b85628"
        strokeWidth="2"
      />
      <circle cx="200" cy="193" r="2.5" fill="#292725" />
    </svg>
  );
}
export function Composer({
  large = false,
  threadId: initialThreadId = null,
  onAccepted,
}: {
  large?: boolean;
  threadId?: string | null;
  onAccepted?: () => void | Promise<void>;
}) {
  const planningFetch = usePlanningFetch();
  const { generation } = usePlanningWorkspace();
  const router = useRouter();
  const [intent, setIntent] = useState<
    "general" | "campaign" | "image" | "video" | "script"
  >("general");
  const [message, setMessage] = useState("");
  const [threadId, setThreadId] = useState(initialThreadId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const threadKey = useRef(idempotencyKey());
  const messageKey = useRef(idempotencyKey());
  const resetScope = useRef({ generation, threadId: initialThreadId });
  useEffect(() => {
    if (
      resetScope.current.generation === generation &&
      resetScope.current.threadId === initialThreadId
    )
      return;
    resetScope.current = { generation, threadId: initialThreadId };
    setThreadId(initialThreadId);
    setMessage("");
    setError("");
    setBusy(false);
    threadKey.current = idempotencyKey();
    messageKey.current = idempotencyKey();
  }, [initialThreadId, generation]);
  const send = async () => {
    const text = message.trim();
    if (!text || busy) return;
    setBusy(true);
    setError("");
    try {
      let target = threadId;
      if (!target) {
        const thread = await planningFetch<{ id: string }>(
          "/api/planning/threads",
          {
            method: "POST",
            headers: { "Idempotency-Key": threadKey.current },
            body: JSON.stringify({ title: "New chat" }),
          },
        );
        target = thread.id;
        setThreadId(target);
        threadKey.current = idempotencyKey();
      }
      await planningFetch(`/api/planning/threads/${target}/messages`, {
        method: "POST",
        headers: { "Idempotency-Key": messageKey.current },
        body: JSON.stringify({ text, intent }),
      });
      setMessage("");
      messageKey.current = idempotencyKey();
      await onAccepted?.();
      if (!initialThreadId) router.replace(`/home/planning/${target}`);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Message could not be saved. Try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  const selectIntent = (name: string) => {
    const next = name.toLowerCase();
    setIntent(intent === next ? "general" : (next as typeof intent));
  };
  return (
    <div className={`composer ${large ? "large" : ""}`}>
      {intent !== "general" && (
        <span className="tool-chip">
          • {intent.charAt(0).toUpperCase() + intent.slice(1)}
          <button
            aria-label={`Remove ${intent} intent`}
            type="button"
            onClick={() => setIntent("general")}
          >
            ×
          </button>
        </span>
      )}
      <div className="message-input">
        <textarea
          aria-label="Message Guido"
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              void send();
            }
          }}
          rows={large ? 3 : 1}
          maxLength={16000}
          placeholder={
            large
              ? "Write a message for Guido"
              : "Ask Guido about your strategy or campaign"
          }
        />
        {!large && (
          <button
            type="button"
            className="icon-button"
            disabled={!message.trim() || busy}
            onClick={() => void send()}
            aria-label="Send"
          >
            <Icon name="send" />
          </button>
        )}
      </div>
      <p className="muted">
        Messages and intent save to this workspace. Image, video, script, and
        file handoffs remain unavailable until Creative is connected.
      </p>
      {error && (
        <p role="alert" className="inline-notice">
          {error}
        </p>
      )}
      <div className="composer-tools">
        {!large && (
          <button
            type="button"
            className="button attach-button"
            disabled
            title="Attachments are unavailable until Creative can verify an uploaded media reference."
            aria-label="Attachments unavailable"
          >
            <Icon name="clip" size={17} />
          </button>
        )}
        {["Image", "Video", "Script", "Campaign"].map((name) => (
          <button
            className={`button pill ${intent === name.toLowerCase() ? "tool-selected" : ""}`}
            type="button"
            key={name}
            aria-pressed={intent === name.toLowerCase()}
            onClick={() => selectIntent(name)}
          >
            <i />
            {name}
          </button>
        ))}
        {large ? (
          <button
            disabled={!message.trim() || busy}
            className="send-label"
            type="button"
            onClick={() => void send()}
          >
            {busy ? "Saving…" : "Send"}
          </button>
        ) : (
          <span className="keyboard-hint">
            <kbd>Enter</kbd> to send · <kbd>Shift</kbd> <kbd>Enter</kbd> new
            line
          </span>
        )}
      </div>
    </div>
  );
}

function Thread({ threadId }: { threadId: string | null }) {
  const planningFetch = usePlanningFetch();
  const { generation } = usePlanningWorkspace();
  const [title, setTitle] = useState("New chat");
  const [version, setVersion] = useState(1);
  const [messages, setMessages] = useState<
    Array<{
      id: string;
      sequence: number;
      role: "user" | "assistant";
      text: string;
      intent: string;
      requestId?: string;
      requestState?: string;
      errorCode?: string;
    }>
  >([]);
  const [error, setError] = useState("");
  const [renameOpen, setRenameOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [nextBeforeSequence, setNextBeforeSequence] = useState<number | null>(
    null,
  );
  const generationRef = useRef(generation);
  const load = useCallback(async () => {
    if (!threadId) {
      setTitle("New chat");
      setMessages([]);
      return;
    }
    try {
      const [thread, page] = await Promise.all([
        planningFetch<{ id: string; title: string; version: number }>(
          `/api/planning/threads/${threadId}`,
        ),
        planningFetch<{
          items: typeof messages;
          nextBeforeSequence: number | null;
        }>(`/api/planning/threads/${threadId}/messages`),
      ]);
      setTitle(thread.title);
      setVersion(thread.version);
      setMessages(page.items);
      setNextBeforeSequence(page.nextBeforeSequence);
      setError("");
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Chat history could not load.",
      );
    }
  }, [threadId, planningFetch]);
  useEffect(() => {
    if (generationRef.current === generation) return;
    generationRef.current = generation;
    setTitle("New chat");
    setVersion(1);
    setMessages([]);
    setError("");
    setNextBeforeSequence(null);
  }, [generation]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (
      !threadId ||
      !messages.some(
        (item) =>
          item.requestState === "pending" || item.requestState === "running",
      )
    )
      return;
    const timer = setInterval(() => {
      const lastSequence = messages.at(-1)?.sequence ?? 0;
      void planningFetch<{ items: typeof messages }>(
        `/api/planning/threads/${threadId}/messages?afterSequence=${lastSequence}`,
      ).then(
        (page) =>
          setMessages((current) => [
            ...current,
            ...page.items.filter(
              (item) => !current.some((existing) => existing.id === item.id),
            ),
          ]),
        () => undefined,
      );
    }, 3000);
    return () => clearInterval(timer);
  }, [threadId, messages, planningFetch]);
  const rename = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const next = String(form.get("title") ?? "").trim();
    if (!threadId || !next) return;
    setBusy(true);
    try {
      const updated = await planningFetch<{ title: string; version: number }>(
        `/api/planning/threads/${threadId}`,
        {
          method: "PATCH",
          headers: { "Idempotency-Key": idempotencyKey() },
          body: JSON.stringify({ title: next, expectedVersion: version }),
        },
      );
      setTitle(updated.title);
      setVersion(updated.version);
      setRenameOpen(false);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Chat could not be renamed.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader title={title}>
        {threadId && (
          <div className="inline">
            <Button onClick={() => setRenameOpen(true)}>Rename</Button>
            <Button
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(
                    `${window.location.origin}/home/planning/${threadId}`,
                  )
                  .then(
                    () => setError("Chat link copied."),
                    () => setError("Unable to copy the protected chat link."),
                  );
              }}
            >
              Copy link
            </Button>
          </div>
        )}
      </PageHeader>
      {error && (
        <div className="inline-notice" role="status">
          {error}
        </div>
      )}
      <div className="thread-body">
        {nextBeforeSequence && threadId && (
          <Button
            onClick={() => {
              void planningFetch<{
                items: typeof messages;
                nextBeforeSequence: number | null;
              }>(
                `/api/planning/threads/${threadId}/messages?beforeSequence=${nextBeforeSequence}`,
              ).then(
                (page) => {
                  setMessages([...page.items, ...messages]);
                  setNextBeforeSequence(page.nextBeforeSequence);
                },
                (cause: unknown) =>
                  setError(
                    cause instanceof Error
                      ? cause.message
                      : "Older messages could not load.",
                  ),
              );
            }}
          >
            Load older messages
          </Button>
        )}
        {!messages.length ? (
          <div className="chat-welcome">
            <GuidoAvatar size={72} />
            <h2>What should we work on?</h2>
            <p>
              Send a message to start a workspace Guido chat. Previous
              local-only chats are not imported.
            </p>
            <div className="thread-links">
              {[
                [
                  "Strategy",
                  "Save campaign drafts and review briefs.",
                  "/strategy",
                ],
                [
                  "Studio",
                  "Creative handoff is unavailable until Creative is connected.",
                  "/studio",
                ],
                [
                  "Brand",
                  "Use authorized brand context when it becomes available.",
                  "/brand",
                ],
              ].map(([label, text, href]) => (
                <Link key={href} href={href}>
                  <strong>{label}</strong>
                  <p>{text}</p>
                  <Icon name="chevron" />
                </Link>
              ))}
            </div>
          </div>
        ) : (
          messages.map((message) => (
            <article
              className={`thread-message ${message.role}`}
              key={message.id}
            >
              <span className="senna-message-label">
                {message.role === "assistant" ? (
                  <>
                    {" "}
                    <GuidoAvatar /> Guido
                  </>
                ) : (
                  "You"
                )}
                {message.intent !== "general" ? ` · ${message.intent}` : ""}
              </span>
              <p>{message.text}</p>
              {message.requestState && (
                <small role="status">
                  {message.requestState}
                  {message.errorCode ? ` · ${message.errorCode}` : ""}
                </small>
              )}
              {(message.requestState === "pending" ||
                message.requestState === "running") &&
                message.requestId && (
                  <Button
                    onClick={() => {
                      void planningFetch(
                        `/api/planning/requests/${message.requestId}/cancel`,
                        {
                          method: "POST",
                          headers: { "Idempotency-Key": idempotencyKey() },
                          body: "{}",
                        },
                      ).then(
                        () => {
                          setMessages((current) =>
                            current.map((item) =>
                              item.id === message.id
                                ? { ...item, requestState: "cancelled" }
                                : item,
                            ),
                          );
                          setError(
                            "The request was cancelled in Planning. A provider call already in progress may still finish externally.",
                          );
                        },
                        (cause: unknown) =>
                          setError(
                            cause instanceof Error
                              ? cause.message
                              : "Request could not be cancelled.",
                          ),
                      );
                    }}
                  >
                    Cancel request
                  </Button>
                )}
            </article>
          ))
        )}
      </div>
      <div className="home-composer">
        <Composer threadId={threadId} onAccepted={load} />
      </div>
      {renameOpen && (
        <Modal title="Rename chat" onClose={() => setRenameOpen(false)}>
          <form onSubmit={(event) => void rename(event)}>
            <label>
              Chat name
              <input
                name="title"
                defaultValue={title}
                maxLength={120}
                required
              />
            </label>
            <Button type="submit" className="dark" disabled={busy}>
              Save
            </Button>
          </form>
        </Modal>
      )}
    </>
  );
}

export function UploadArea({
  label = "Choose files",
  accept = "image/*,video/*",
  onFiles,
}: {
  label?: string;
  accept?: string;
  onFiles?: (files: File[]) => void;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const receive = (list: FileList | null) => {
    if (!list) return;
    const values = Array.from(list);
    setFiles(values);
    onFiles?.(values);
  };
  return (
    <fieldset
      className="upload-area"
      aria-label="Upload files"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        receive(e.dataTransfer.files);
      }}
    >
      <Icon name="download" size={28} />
      <h3>Drop photos and videos here</h3>
      <p>
        Photos: JPG, PNG or WebP up to 10 MB. Videos: MP4 or MOV up to 50 MB.
      </p>
      <label className="button">
        {label}
        <input
          hidden
          multiple
          type="file"
          accept={accept}
          onChange={(e) => receive(e.target.files)}
        />
      </label>
      {files.map((f) => (
        <p key={f.name}>
          {f.name} · {(f.size / 1024 / 1024).toFixed(1)} MB{" "}
          <span className="tag">Local file</span>
        </p>
      ))}
    </fieldset>
  );
}
export function InfoRow({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="info-row">
      <div>
        <strong>{title}</strong>
        {description && <p>{description}</p>}
      </div>
      <div className="row-control">{children}</div>
    </div>
  );
}
