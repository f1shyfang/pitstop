"use client";

import { useAuth } from "@clerk/nextjs";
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
import { planningBytesRemaining } from "@/modules/planning/client/path";
import type { MessageMedia } from "@/modules/planning/domain/message-media";
import { Brand } from "./brand";
import { ChatThread, RecentChats, Composer as RelayComposer } from "./chat";
import { Extras } from "./extras";
import { GuidoSuggestions } from "./guido-suggestions";
import { AttachmentPicker, AttachmentPreview } from "./message-attachments";
import {
  type RelayRequestStatus,
  RelayRequestStatusPanel,
} from "./relay-request-status";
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
  const [dark, setDark] = useStored("dark", false);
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
          <WorkspaceContent
            key={`${identity.actor.id}:${identity.selectedWorkspace.id}:${identity.generation}`}
            path={path}
            workspace={identity.selectedWorkspace.name}
            dark={dark}
            setDark={setDark}
            notify={notify}
          />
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
  const [goal, setGoal] = useState<string>();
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
      setGoal(undefined);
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
          <Button href="/home/planning/new">New workspace chat</Button>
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
        <RelayComposer
          workspace={workspace}
          hasGoal={
            goal === undefined || goalError ? undefined : Boolean(goal.trim())
          }
        />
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
  const planningFetch = usePlanningFetch("resource-denied");
  const { generation, isCurrent } = usePlanningWorkspace();
  const router = useRouter();
  const { selectedWorkspace } = useWorkspace();
  const input = useRef<HTMLTextAreaElement>(null);
  const [intent, setIntent] = useState<
    "general" | "campaign" | "image" | "video" | "script"
  >("general");
  const [message, setMessage] = useState("");
  const [media, setMedia] = useState<MessageMedia[]>([]);
  const [picker, setPicker] = useState(false);
  const lastBody = useRef("");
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
    setPicker(false);
    setMedia([]);
    setMessage("");
    setError("");
    setBusy(false);
    threadKey.current = idempotencyKey();
    messageKey.current = idempotencyKey();
  }, [initialThreadId, generation]);
  const text = message.trim();
  const body = JSON.stringify({
    text,
    intent,
    ...(media.length ? { mediaIds: media } : {}),
  });
  const remaining = planningBytesRemaining(body);
  const byteCount = Math.abs(remaining);
  const budget = `${byteCount} ${byteCount === 1 ? "byte" : "bytes"}`;
  const cannotSend = !text || busy || picker || remaining < 0;
  const send = async () => {
    if (cannotSend) return;
    if (lastBody.current !== body) messageKey.current = idempotencyKey();
    lastBody.current = body;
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
        if (!isCurrent(generation)) return;
        target = thread.id;
        setThreadId(target);
        threadKey.current = idempotencyKey();
      }
      await planningFetch(`/api/planning/threads/${target}/messages`, {
        method: "POST",
        headers: { "Idempotency-Key": messageKey.current },
        body,
      });
      if (!isCurrent(generation)) return;
      setMedia([]);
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
            disabled={busy}
            aria-label={`Remove ${intent} intent`}
            type="button"
            onClick={() => setIntent("general")}
          >
            ×
          </button>
        </span>
      )}
      {picker && selectedWorkspace && (
        <AttachmentPicker
          workspaceId={selectedWorkspace.id}
          selected={media}
          onClose={() => setPicker(false)}
          onAdd={(ref) => {
            if (!isCurrent(generation)) return;
            setMedia((current) =>
              current.length >= 10 ||
              current.some((m) => m.mediaId === ref.mediaId)
                ? current
                : [...current, ref],
            );
            setPicker(false);
          }}
        />
      )}
      {selectedWorkspace && media.length > 0 && (
        <div className="inline" style={{ overflowX: "auto" }}>
          {media.map((ref, index) => (
            <div key={ref.mediaId}>
              <AttachmentPreview
                workspaceId={selectedWorkspace.id}
                media={ref}
              />
              <button
                type="button"
                className="button"
                disabled={busy}
                aria-label={`Remove attachment ${index + 1}`}
                onClick={() => setMedia(media.filter((m) => m !== ref))}
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="message-input">
        <textarea
          ref={input}
          aria-label="Message Guido"
          value={message}
          disabled={busy}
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
            disabled={cannotSend}
            onClick={() => void send()}
            aria-label="Send"
          >
            <Icon name="send" />
          </button>
        )}
      </div>
      {selectedWorkspace && (
        <GuidoSuggestions
          workspace={selectedWorkspace.name}
          owner={selectedWorkspace.role === "owner"}
          task={intent}
          message={message}
          limit={16000}
          disabled={busy}
          onInsert={(value) => {
            setMessage(value);
            input.current?.focus();
          }}
        />
      )}
      <p className="muted">
        Messages and attachments save to this workspace. Guido reads text only.
        Image, video and script generation are unavailable.
      </p>
      {remaining < 0 ? (
        <p role="alert" className="inline-notice">
          {budget} over the 16 KiB limit. Shorten the message
          {media.length ? " or remove an attachment" : ""} to send.
        </p>
      ) : (
        (media.length > 0 || remaining < 1024) && (
          <p className="muted">
            {budget} remaining of 16 KiB, including message details.
          </p>
        )
      )}
      {error && (
        <p role="alert" className="inline-notice">
          {error}
        </p>
      )}
      <div className="composer-tools">
        <button
          type="button"
          className="button attach-button"
          disabled={busy || !selectedWorkspace || media.length >= 10}
          aria-label="Attach workspace media"
          onClick={() => setPicker(true)}
        >
          <Icon name="clip" size={17} />
        </button>
        {["Image", "Video", "Script", "Campaign"].map((name) => (
          <button
            className={`button pill ${intent === name.toLowerCase() ? "tool-selected" : ""}`}
            type="button"
            key={name}
            disabled={busy}
            aria-pressed={intent === name.toLowerCase()}
            onClick={() => selectIntent(name)}
          >
            <i />
            {name}
          </button>
        ))}
        {large ? (
          <button
            disabled={cannotSend}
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

type ThreadMessage = {
  media?: MessageMedia[];
  mediaUnavailable?: boolean;
  id: string;
  sequence: number;
  role: "user" | "assistant";
  text: string;
  intent: string;
  requestId?: string;
  requestState?: string;
  errorCode?: string;
};
function hasPendingRequest(
  messages: ThreadMessage[],
  blocked: ReadonlySet<string>,
  current?: ReadonlyMap<string, RelayRequestStatus>,
) {
  return messages.some((message) => {
    const id = message.requestId;
    if (id && blocked.has(id)) return false;
    const state =
      (id ? current?.get(id)?.state : undefined) ?? message.requestState;
    return state === "pending" || state === "running";
  });
}

function Thread({ threadId }: { threadId: string | null }) {
  const planningFetch = usePlanningFetch("resource-denied");
  // A context render can replace the client without changing the conversation.
  const currentFetch = useRef(planningFetch);
  currentFetch.current = planningFetch;
  const { generation } = usePlanningWorkspace();
  const identity = useWorkspace();
  const auth = useAuth();
  const threadScope = JSON.stringify([
    identity.status,
    identity.actor?.id,
    identity.selectedWorkspace?.id,
    generation,
    identity.selectedWorkspace?.role,
    auth.sessionId,
    auth.isLoaded,
    auth.isSignedIn,
    threadId,
  ]);
  const sessionReady = Boolean(
    auth.isLoaded && auth.isSignedIn && auth.sessionId,
  );
  const liveThreadScope = useRef(threadScope);
  liveThreadScope.current = threadScope;
  const threadMounted = useRef(false);
  const threadReadEpoch = useRef(0);
  const requestStatuses = useRef({
    scope: threadScope,
    rows: new Map<string, RelayRequestStatus>(),
    pendingKeys: new Map<string, string>(),
    blocked: new Set<string>(),
    historyLoaded: false,
  });
  if (requestStatuses.current.scope !== threadScope)
    requestStatuses.current = {
      scope: threadScope,
      rows: new Map(),
      pendingKeys: new Map(),
      blocked: new Set(),
      historyLoaded: false,
    };
  const [loadedScope, setLoadedScope] = useState("");
  const [title, setTitle] = useState("New chat");
  const [version, setVersion] = useState(1);
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const liveIdentity = useRef(identity);
  liveIdentity.current = identity;
  const currentThread = useCallback(() => {
    const captured = liveIdentity.current,
      current = captured.current();
    return (
      threadMounted.current &&
      sessionReady &&
      liveThreadScope.current === threadScope &&
      current.status === "ready" &&
      current.actor?.id === captured.actor?.id &&
      current.selectedWorkspace?.id === captured.selectedWorkspace?.id &&
      current.generation === captured.generation &&
      current.selectedWorkspace?.role === captured.selectedWorkspace?.role
    );
  }, [threadScope, sessionReady]);
  const mergeRequestStates = useCallback(
    (items: ThreadMessage[]) =>
      items.map((item) => {
        const status =
          item.requestId && requestStatuses.current.scope === threadScope
            ? requestStatuses.current.rows.get(item.requestId)
            : undefined;
        return status
          ? {
              ...item,
              requestState: status.state,
              errorCode: status.errorCode ?? undefined,
            }
          : item;
      }),
    [threadScope],
  );
  const visibleMessages = loadedScope === threadScope ? messages : [];
  const [error, setError] = useState("");
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameError, setRenameError] = useState("");
  const [renameConflict, setRenameConflict] = useState(false);
  const renameCommand = useRef<{
    scope: string;
    body: string;
    key: string;
  } | null>(null);
  const [manualLink, setManualLink] = useState("");
  const [copying, setCopying] = useState(false);
  const [olderRead, setOlderRead] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [nextBeforeSequence, setNextBeforeSequence] = useState<number | null>(
    null,
  );
  const [historyError, setHistoryError] = useState<{
    scope: string;
    message: string;
  } | null>(null);
  const [blockedRequests, setBlockedRequests] = useState(new Set<string>());
  const [newMessageError, setNewMessageError] = useState("");
  const [moreNewMessages, setMoreNewMessages] = useState(false);
  useEffect(() => {
    threadMounted.current = true;
    return () => {
      threadMounted.current = false;
      threadReadEpoch.current++;
    };
  }, []);
  const withdrawOnDenial = useCallback(
    (cause: unknown) => {
      if (
        typeof cause !== "object" ||
        !cause ||
        !("status" in cause) ||
        ![401, 403, 404].includes(Number(cause.status))
      )
        return false;
      threadReadEpoch.current++;
      requestStatuses.current.rows.clear();
      requestStatuses.current.historyLoaded = false;
      setLoadedScope("");
      setMessages([]);
      setRenameOpen(false);
      setNextBeforeSequence(null);
      setHistoryError({
        scope: threadScope,
        message: errorMessage(cause, "Chat history is unavailable."),
      });
      return true;
    },
    [threadScope],
  );
  const messagePoll = useRef({
    owner: "",
    pending: false,
    followUpAfter: null as number | null,
    cursor: null as number | null,
  });
  const refreshNewMessages = useCallback(
    async (answerAfter?: number) => {
      if (!threadId || !currentThread()) return;
      const epoch = threadReadEpoch.current;
      const owner = JSON.stringify([threadScope, epoch]);
      if (messagePoll.current.owner !== owner)
        messagePoll.current = {
          owner,
          pending: false,
          followUpAfter: null,
          cursor: null,
        };
      const poll = messagePoll.current;
      // A newly visible answer can precede the newest question. An earlier
      // in-flight page may also predate the answer's commit.
      if (answerAfter != null)
        poll.followUpAfter = Math.min(
          poll.followUpAfter ?? answerAfter,
          answerAfter,
        );
      if (poll.pending) return;
      poll.pending = true;
      try {
        do {
          const lastSequence =
            poll.followUpAfter !== null
              ? Math.min(poll.followUpAfter, poll.cursor ?? poll.followUpAfter)
              : (poll.cursor ??
                Number(messagesRef.current.at(-1)?.sequence ?? 0));
          poll.followUpAfter = null;
          poll.cursor = lastSequence;
          try {
            const page = await currentFetch.current<{
              items: ThreadMessage[];
              nextAfterSequence?: number | null;
            }>(
              `/api/planning/threads/${threadId}/messages?afterSequence=${lastSequence}`,
            );
            if (!currentThread() || threadReadEpoch.current !== epoch) return;
            const after = page.nextAfterSequence;
            if (
              !Array.isArray(page.items) ||
              (after != null &&
                (!Number.isSafeInteger(after) || after <= lastSequence))
            )
              throw new Error("New messages could not be verified.");
            // The server may omit unavailable answers while still advancing the page.
            poll.cursor = after ?? null;
            setNewMessageError("");
            setMoreNewMessages(after != null);
            if (page.items.length) {
              setMessages((current) => {
                const byId = new Map(current.map((item) => [item.id, item]));
                for (const item of page.items)
                  if (!byId.has(item.id)) byId.set(item.id, item);
                return mergeRequestStates(
                  [...byId.values()].sort((a, b) => a.sequence - b.sequence),
                );
              });
            }
          } catch (cause) {
            if (!currentThread() || threadReadEpoch.current !== epoch) return;
            if (withdrawOnDenial(cause)) return;
            setNewMessageError(
              errorMessage(cause, "New messages could not load."),
            );
          }
        } while (poll.followUpAfter !== null);
      } finally {
        poll.pending = false;
      }
    },
    [
      currentThread,
      threadId,
      threadScope,
      mergeRequestStates,
      withdrawOnDenial,
    ],
  );
  const load = useCallback(async () => {
    if (!currentThread()) return;
    const epoch = ++threadReadEpoch.current;
    setManualLink("");
    setOlderRead(null);
    setHistoryError(null);
    setNewMessageError("");
    setMoreNewMessages(false);
    if (!threadId) {
      setTitle("New chat");
      setMessages([]);
      setLoadedScope(threadScope);
      return;
    }
    // Promise.all reports only the first failure. A later denial on the other
    // read must still withdraw this snapshot unless a newer load superseded it.
    async function readHistory<T>(path: string) {
      try {
        return await currentFetch.current<T>(path);
      } catch (cause) {
        if (currentThread() && threadReadEpoch.current === epoch)
          withdrawOnDenial(cause);
        throw cause;
      }
    }
    try {
      const [thread, page] = await Promise.all([
        readHistory<{ id: string; title: string; version: number }>(
          `/api/planning/threads/${threadId}`,
        ),
        readHistory<{
          items: typeof messages;
          nextBeforeSequence: number | null;
        }>(`/api/planning/threads/${threadId}/messages`),
      ]);
      if (!currentThread() || threadReadEpoch.current !== epoch) return;
      if (thread.id !== threadId || !Array.isArray(page.items))
        throw new Error("Chat history could not be verified.");
      // Retire reads from before this snapshot. For an answer that committed
      // while it was in flight, ask again using current viewer permissions.
      threadReadEpoch.current++;
      requestStatuses.current.historyLoaded = true;
      const missing = page.items.find(
        (question) =>
          question.role === "user" &&
          question.requestId &&
          !requestStatuses.current.blocked.has(question.requestId) &&
          requestStatuses.current.rows.get(question.requestId)?.state ===
            "succeeded" &&
          !page.items.some(
            (item) =>
              item.requestId === question.requestId &&
              item.role === "assistant",
          ),
      );
      if (missing) void refreshNewMessages(Number(missing.sequence));
      setLoadedScope(threadScope);
      setTitle(thread.title);
      setVersion(thread.version);
      setMessages(mergeRequestStates(page.items));
      setNextBeforeSequence(page.nextBeforeSequence);
      setError("");
    } catch (cause) {
      if (!currentThread() || threadReadEpoch.current !== epoch) return;
      if (withdrawOnDenial(cause)) return;
      setHistoryError({
        scope: threadScope,
        message: errorMessage(cause, "Chat history could not load."),
      });
    }
  }, [
    threadId,
    currentThread,
    threadScope,
    mergeRequestStates,
    withdrawOnDenial,
    refreshNewMessages,
  ]);
  useEffect(() => {
    setLoadedScope("");
    setBlockedRequests(requestStatuses.current.blocked);
    setCopying(false);
    renameCommand.current = null;
    setError("");
    setRenameOpen(false);
    setBusy(false);
    setMessages([]);
    setNextBeforeSequence(null);
    void load();
  }, [load]);
  useEffect(() => {
    if (!hasPendingRequest(visibleMessages, blockedRequests)) return;
    const session = requestStatuses.current;
    const timer = setInterval(() => {
      // A final callback may already be queued when a denial clears the timer.
      if (
        session === requestStatuses.current &&
        session.historyLoaded &&
        hasPendingRequest(messagesRef.current, session.blocked, session.rows)
      )
        void refreshNewMessages();
    }, 3000);
    return () => clearInterval(timer);
  }, [visibleMessages, refreshNewMessages, blockedRequests]);
  const blockRequest = (id: string) => {
    if (!currentThread()) return;
    const session = requestStatuses.current;
    session.blocked = new Set(session.blocked).add(id);
    setBlockedRequests(session.blocked);
  };
  const acceptRequestStatus = (status: RelayRequestStatus) => {
    if (!currentThread()) return;
    const previous = requestStatuses.current.rows.get(status.id);
    if (previous && previous.version > status.version) return;
    const session = requestStatuses.current;
    if (session.blocked.has(status.id)) {
      session.blocked = new Set(session.blocked);
      session.blocked.delete(status.id);
      setBlockedRequests(session.blocked);
    }
    if (!previous || previous.version < status.version) {
      requestStatuses.current.rows.set(status.id, status);
      setMessages((current) => mergeRequestStates(current));
    }
    if (
      status.state === "succeeded" &&
      !messagesRef.current.some(
        (message) =>
          message.requestId === status.id && message.role === "assistant",
      )
    ) {
      const question = messagesRef.current.find(
        (message) => message.requestId === status.id && message.role === "user",
      );
      if (question) void refreshNewMessages(Number(question.sequence));
    }
  };
  const rename = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!threadId || busy || renameConflict || !currentThread()) return;
    const next = String(
      new FormData(event.currentTarget).get("title") ?? "",
    ).trim();
    if (!next || [...next].length > 120) {
      setRenameError("Enter a chat name of 1 to 120 characters.");
      return;
    }
    const epoch = threadReadEpoch.current;
    const body = JSON.stringify({ title: next, expectedVersion: version });
    const prior = renameCommand.current;
    const retry = prior?.scope === threadScope && prior.body === body;
    const key = retry ? prior.key : idempotencyKey();
    renameCommand.current = { scope: threadScope, body, key };
    setBusy(true);
    setRenameError("");
    try {
      const path = `/api/planning/threads/${threadId}`;
      type Metadata = { id: string; title: string; version: number };
      const updated = await planningFetch<Metadata>(path, {
        method: "PATCH",
        headers: { "Idempotency-Key": key },
        body,
      });
      if (!currentThread() || threadReadEpoch.current !== epoch) return;
      if (
        updated.id !== threadId ||
        updated.version !== version + 1 ||
        updated.title !== next
      )
        throw Error("Unexpected rename receipt");
      // A recovered receipt can predate a later edit by another member.
      const latest = retry ? await planningFetch<Metadata>(path) : updated;
      if (!currentThread() || threadReadEpoch.current !== epoch) return;
      if (
        latest.id !== threadId ||
        !Number.isSafeInteger(latest.version) ||
        latest.version < updated.version ||
        !latest.title
      )
        throw Error("Chat metadata missing");
      setTitle(latest.title);
      setVersion(latest.version);
      setRenameOpen(false);
      renameCommand.current = null;
    } catch (cause) {
      if (
        !currentThread() ||
        threadReadEpoch.current !== epoch ||
        withdrawOnDenial(cause)
      )
        return;
      const conflict = Boolean(
        cause &&
          typeof cause === "object" &&
          "status" in cause &&
          cause.status === 409,
      );
      setRenameConflict(conflict);
      setRenameError(
        conflict
          ? "This chat changed. Reload it before renaming."
          : "The rename could not be confirmed. Retry to check the saved name.",
      );
    } finally {
      if (currentThread()) setBusy(false);
    }
  };
  const copyLink = async () => {
    if (!threadId || copying || !currentThread()) return;
    const epoch = threadReadEpoch.current;
    const current = () => currentThread() && threadReadEpoch.current === epoch;
    setCopying(true);
    setManualLink("");
    setError("");
    try {
      const verified = planningFetch<{ id: string }>(
        `/api/planning/threads/${threadId}`,
      ).then((thread) => {
        if (!current() || thread.id !== threadId)
          throw Error("Chat identity mismatch");
        return `${window.location.origin}/home/planning/${threadId}`;
      });
      // WebKit requires the write to begin in the click handler. Only the
      // authorized response can supply data to the pending clipboard item.
      async function startCopy() {
        const clipboard = navigator.clipboard;
        if (
          typeof ClipboardItem === "function" &&
          typeof clipboard?.write === "function"
        ) {
          const data = verified.then((link) => {
            if (!current()) throw Error("Chat changed");
            return new Blob([link], { type: "text/plain" });
          });
          // A browser may reject the write before consuming the data promise.
          void data.catch(() => undefined);
          await clipboard.write([new ClipboardItem({ "text/plain": data })]);
        } else {
          const link = await verified;
          if (!current()) return false;
          await clipboard.writeText(link);
        }
        return true;
      }
      const [link, copied] = await Promise.all([
        verified,
        startCopy().catch(() => false),
      ]);
      if (!current()) return;
      if (copied) setError("Chat link copied.");
      else setManualLink(link);
    } catch (cause) {
      if (current() && !withdrawOnDenial(cause))
        setError("Unable to verify this chat link. Try again.");
    } finally {
      if (currentThread()) setCopying(false);
    }
  };
  const loadOlder = async () => {
    const epoch = threadReadEpoch.current;
    if (
      !threadId ||
      !nextBeforeSequence ||
      olderRead === epoch ||
      !currentThread()
    )
      return;
    setOlderRead(epoch);
    setError("");
    try {
      const page = await planningFetch<{
        items: typeof messages;
        nextBeforeSequence: number | null;
      }>(
        `/api/planning/threads/${threadId}/messages?beforeSequence=${nextBeforeSequence}`,
      );
      if (!currentThread() || threadReadEpoch.current !== epoch) return;
      const before = page.nextBeforeSequence;
      if (
        !Array.isArray(page.items) ||
        (before != null &&
          (!Number.isSafeInteger(before) ||
            before < 1 ||
            before >= nextBeforeSequence))
      )
        throw Error("Older messages could not be verified.");
      setMessages((current) => {
        const byId = new Map(
          [...page.items, ...current].map((item) => [item.id, item]),
        );
        return mergeRequestStates(
          [...byId.values()].sort((a, b) => a.sequence - b.sequence),
        );
      });
      setNextBeforeSequence(before);
    } catch (cause) {
      if (
        currentThread() &&
        threadReadEpoch.current === epoch &&
        !withdrawOnDenial(cause)
      )
        setError(errorMessage(cause, "Older messages could not load."));
    } finally {
      if (currentThread())
        setOlderRead((active) => (active === epoch ? null : active));
    }
  };
  const historyNotice = historyError?.scope === threadScope && (
    <div className="inline-notice" role="alert">
      <span>{historyError.message}</span>
      <Button onClick={() => void load()}>Retry chat history</Button>
    </div>
  );
  if (threadId && loadedScope !== threadScope)
    return (
      <>
        <PageHeader
          title={historyNotice ? "Chat history unavailable" : "Loading chat…"}
        />
        {historyNotice}
      </>
    );
  return (
    <>
      <PageHeader title={threadId ? title : "New chat"}>
        {threadId && (
          <div className="inline">
            <Button
              onClick={() => {
                setRenameOpen(true);
                setRenameError("");
                setRenameConflict(false);
              }}
            >
              Rename
            </Button>
            <Button disabled={copying} onClick={() => void copyLink()}>
              Copy link
            </Button>
          </div>
        )}
      </PageHeader>
      {historyNotice}
      {loadedScope === threadScope && error && (
        <div className="inline-notice" role="status">
          {error}
        </div>
      )}
      {loadedScope === threadScope && threadId && manualLink && (
        <label>
          Copy this protected chat link
          <input
            readOnly
            value={manualLink}
            onFocus={(event) => event.currentTarget.select()}
          />
        </label>
      )}
      <div className="thread-body">
        {loadedScope === threadScope && nextBeforeSequence && threadId && (
          <Button
            disabled={olderRead === threadReadEpoch.current}
            onClick={() => void loadOlder()}
          >
            Load older messages
          </Button>
        )}
        {!visibleMessages.length ? (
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
          visibleMessages.map((message, index) => (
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
              {message.role === "assistant" &&
              message.requestId &&
              blockedRequests.has(message.requestId) ? (
                <p>This answer is unavailable.</p>
              ) : (
                <>
                  <p>{message.text}</p>
                  {message.mediaUnavailable && <p>Attachments unavailable</p>}
                  {identity.selectedWorkspace &&
                    message.media?.map((ref) => (
                      <AttachmentPreview
                        key={ref.mediaId}
                        workspaceId={identity.selectedWorkspace?.id ?? ""}
                        media={ref}
                      />
                    ))}
                </>
              )}
              {message.requestId &&
                threadId &&
                visibleMessages.findIndex(
                  (item) => item.requestId === message.requestId,
                ) === index && (
                  <RelayRequestStatusPanel
                    key={`${threadScope}:${message.requestId}`}
                    threadId={threadId}
                    requestId={message.requestId}
                    initialState={message.requestState}
                    initialError={message.errorCode}
                    knownStatus={requestStatuses.current.rows.get(
                      message.requestId,
                    )}
                    blockedByThread={blockedRequests.has(message.requestId)}
                    pendingKey={requestStatuses.current.pendingKeys.get(
                      message.requestId,
                    )}
                    onKeyChange={(id, key) => {
                      if (!currentThread()) return;
                      if (key) requestStatuses.current.pendingKeys.set(id, key);
                      else requestStatuses.current.pendingKeys.delete(id);
                    }}
                    onDenied={blockRequest}
                    onStatus={acceptRequestStatus}
                  />
                )}
            </article>
          ))
        )}
      </div>
      <div className="home-composer">
        {newMessageError && <div role="alert">{newMessageError}</div>}
        {(newMessageError || moreNewMessages) && (
          <Button onClick={() => void refreshNewMessages()}>
            {newMessageError ? "Retry new messages" : "Load more new messages"}
          </Button>
        )}
        <Composer key={threadScope} threadId={threadId} onAccepted={load} />
      </div>
      {renameOpen && loadedScope === threadScope && (
        <Modal title="Rename chat" onClose={() => setRenameOpen(false)}>
          <form onSubmit={(event) => void rename(event)}>
            <label>
              Chat name
              <input
                name="title"
                defaultValue={title}
                disabled={busy || renameConflict}
                required
              />
            </label>
            {renameError && <p role="alert">{renameError}</p>}
            {renameConflict && (
              <Button
                onClick={() => {
                  setRenameOpen(false);
                  void load();
                }}
              >
                Reload chat
              </Button>
            )}
            <Button
              type="submit"
              className="dark"
              disabled={busy || renameConflict}
            >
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
