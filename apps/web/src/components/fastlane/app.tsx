"use client";

import { useClerk } from "@clerk/nextjs";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  useWorkspace,
  type WorkspaceState,
} from "@/components/providers/workspace-provider";
import { Brand } from "./brand";
import { Extras } from "./extras";
import { Settings } from "./settings";
import { Strategy } from "./strategy";
import { Studio } from "./studio";
import {
  Button,
  DotText,
  Icon,
  Logo,
  Modal,
  Notice,
  PageHeader,
  ReferenceImage,
  useStored,
} from "./ui";

const toastScope = (state: WorkspaceState) =>
  JSON.stringify([
    state.status,
    state.actor?.id ?? null,
    state.selectedWorkspace?.id ?? null,
    state.generation,
  ]);

export default function Slowlane() {
  const path = usePathname();
  const clerk = useClerk();
  const identity = useWorkspace();
  const [dark, setDark] = useStored("dark", false);
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [menu, setMenu] = useState("");
  const [storedChatTitle, setChatTitle] = useStored(
    "chatTitle",
    "Welcome to the new Slowlane",
  );
  const chatTitle =
    storedChatTitle === "Welcome to the new Fastlane"
      ? "Welcome to the new Slowlane"
      : storedChatTitle;
  const [mobile, setMobile] = useState(false);
  const [toast, setToast] = useState<{
    id: number;
    message: string;
    scope: string;
  } | null>(null);
  const toastSequence = useRef(0);
  const visibleToastScope = toastScope(identity);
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
    document.title = `${path === "/" || path === "/home" ? "Home" : path.split("/").filter(Boolean).pop()?.replaceAll("-", " ") || "Home"} · Slowlane`;
  }, [path]);
  // Reset shell-local overlays whenever the authoritative workspace scope changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: these values intentionally act as a change key.
  useEffect(() => {
    setMenu("");
    setMobile(false);
  }, [
    identity.actor?.id,
    identity.generation,
    identity.selectedWorkspace?.id,
    identity.status,
  ]);
  useEffect(() => {
    if (toast && toast.scope !== visibleToastScope) setToast(null);
  }, [toast, visibleToastScope]);
  const home = path === "/" || path === "/home";
  const thread = path.startsWith("/home/");
  const workspace = identity.selectedWorkspace?.name ?? "No workspace";
  const actorName =
    identity.actor?.displayName || identity.actor?.email || "Account";
  const signOut = async () => {
    identity.clear();
    try {
      await clerk.signOut();
    } catch (error) {
      await identity.refresh();
      notify(
        error instanceof Error
          ? error.message
          : "Sign out could not be completed.",
      );
    }
  };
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
              {label === "Analytics" && <span className="tag">Growth</span>}
            </Link>
          ))}
        </nav>
        <Link className="new-chat" href="/home/new">
          <span className="plus-key">
            <Icon name="plus" size={17} />
          </span>
          <span>
            Start a chat with
            <br />
            Relay
          </span>
        </Link>
        <div className="recent">
          <span className="label">Today</span>
          <Link href="/home/welcome">
            <span>
              {chatTitle.length > 16
                ? `${chatTitle.slice(0, 16)}...`
                : chatTitle}{" "}
              <time className="matrix">10:11p</time>
            </span>
            <p>Hi Michael, I&apos;m Relay. Wel...</p>
          </Link>
          <button
            className="recent-more"
            type="button"
            aria-label="More for Welcome to the new Slowlane"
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
            <Button href="/refer">Refer and earn</Button>
            <Button href="/support">Support</Button>
          </div>
          <Link href="/settings/billing" className="senna-status">
            <span>
              Relay <strong>Stopped</strong>
            </span>
            <small>Plan ended</small>
          </Link>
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
              <small>610 credits</small>
              <small>
                Shared by your 2<br />
                workspaces
              </small>
            </span>
            <Icon name={menu === "account" ? "down" : "up"} size={15} />
          </button>
          {menu === "account" && (
            <div className="popover account-popover">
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
            <h1>Create or join a workspace</h1>
            <p>
              Your account is ready. Create your first workspace or accept an
              invitation before opening workspace content.
            </p>
            <div className="modal-actions">
              <Button href="/settings/workspaces">Create a workspace</Button>
              <Button href="/settings/account">Account and security</Button>
            </div>
          </section>
        ) : identity.status === "loading" ? (
          <p role="status">Loading your workspace…</p>
        ) : identity.status === "signed_out" ? (
          <section className="surface section-space">
            <h1>Sign in to continue</h1>
            <p>Your workspace content appears after your account is loaded.</p>
            <Button href="/sign-in">Sign in</Button>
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
  if (thread) return <Thread welcome={path !== "/home/new"} />;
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
  return (
    <>
      <header className="home-header">
        <div>
          <h1>Evening, Michael</h1>
          <p>
            <span className="goal-label">
              <i /> Goal
            </span>{" "}
            Get more leads for {workspace}
          </p>
        </div>
        <div className="home-header-right">
          <div className="clock-block">
            <DotText text="10:58 PM" height={20} />
            <small>Sat 24 Oct · {workspace} · 610 credits · Plan ended</small>
          </div>
          <Button href="/home/new">Ask Relay</Button>
          <ThemeSwitch dark={dark} setDark={setDark} />
        </div>
      </header>
      <div className="dashboard-grid">
        <section className="next-up">
          <div className="label orange">
            <span className="diamond" /> Next up · the 1 thing that needs you
          </div>
          <h2>Posts are paused</h2>
          <p>Your plan ended. Nothing posts until a plan is picked.</p>
          <Button href="/settings/billing">Choose plan</Button>
        </section>
        <section className="instruments" aria-label="Pace and instruments">
          <div className="pace-main">
            <div className="pace-readout">
              <span className="label">Pace</span>
              <DotText text="0" height={36} />
              <p>views a day, Sun to Fri</p>
              <p>No views Sun to Fri.</p>
            </div>
            <PaceDial />
          </div>
          <div className="metrics">
            <div className="metric">
              <span className="label">Posts out</span>
              <p>
                <DotText text="0" height={17} /> <span>of 0 this week</span>
              </p>
              <small>Nothing booked yet</small>
            </div>
            <div className="metric">
              <span className="label">Ad spend this week</span>
              <p>None</p>
              <small>No ads running. Relay can add them to a campaign.</small>
            </div>
            <div className="metric">
              <span className="label">Credits</span>
              <DotText text="610" height={21} />
            </div>
          </div>
        </section>
      </div>
      <div className="senna-space">
        <section className="senna-now">
          <div>
            <span className="label">Relay now</span>
            <Link href="/home/new">Open chat ›</Link>
          </div>
          <div className="senna-portrait">
            <ReferenceImage kind="home" />
          </div>
          <h3>Ready for what&apos;s next</h3>
          <p>Nothing is running right now.</p>
        </section>
      </div>
      <div className="home-composer">
        <Notice />
        <Composer />
      </div>
    </>
  );
}
function PaceDial() {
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
export function Composer({ large = false }: { large?: boolean }) {
  const [tool, setTool] = useState(large ? "Image" : "");
  const [message, setMessage] = useState("");
  const [attachment, setAttachment] = useState("");
  return (
    <div className={`composer ${large ? "large" : ""}`}>
      <div className="message-input">
        {tool && large && (
          <span className="tool-chip">
            • {tool}
            <button
              aria-label={`Remove ${tool} tool`}
              type="button"
              onClick={() => setTool("")}
            >
              ×
            </button>
          </span>
        )}
        <textarea
          aria-label="Message Relay"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          rows={large ? 3 : 1}
          placeholder={
            large
              ? `Describe the ${tool.toLowerCase() || "post"}. Relay prices it for you to approve.`
              : "Ask Relay for an ad, a campaign, or anything about Slowlane"
          }
        />
        {!large && (
          <button
            type="button"
            className="icon-button"
            disabled
            aria-label="Send"
          >
            <Icon name="send" />
          </button>
        )}
      </div>
      {attachment && (
        <div className="attachment">
          {attachment}
          <button type="button" onClick={() => setAttachment("")}>
            ×
          </button>
        </div>
      )}
      <div className="composer-tools">
        {!large && (
          <label
            className="button attach-button"
            title="Attach photos or videos"
          >
            <Icon name="clip" size={17} />
            <input
              type="file"
              accept="image/*,video/*"
              hidden
              onChange={(e) => setAttachment(e.target.files?.[0]?.name || "")}
            />
          </label>
        )}
        {["Image", "Video", "Script", "Campaign"].map((name) => (
          <button
            className={`button pill ${tool === name ? "tool-selected" : ""}`}
            type="button"
            key={name}
            aria-pressed={tool === name}
            onClick={() => setTool(tool === name ? "" : name)}
          >
            <i />
            {name}
          </button>
        ))}
        {large ? (
          <button disabled className="send-label" type="button">
            Send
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
function Thread({ welcome }: { welcome: boolean }) {
  return (
    <>
      <PageHeader
        title={welcome ? "Welcome to the new Slowlane" : "New chat"}
      />
      <div className="thread-body">
        {welcome ? (
          <>
            <span className="senna-message-label">
              <Logo /> Relay
            </span>
            <h2>Hi Michael, I&apos;m Relay.</h2>
            <p>
              Welcome to the new Slowlane. We moved your workspace over. Below
              is what you can see here, and what is still in classic.
            </p>
            <div className="thread-links">
              {[
                [
                  "Home",
                  "The one thing that needs you, your pace, and what I’m doing.",
                  "/home",
                ],
                [
                  "Strategy",
                  "Plan campaigns, choose your audience, and review your calendar.",
                  "/strategy",
                ],
                [
                  "Studio",
                  "Make a post, explore formats, and find your content.",
                  "/studio",
                ],
                ["Radar", "See what your competitors are running.", "/radar"],
                ["Brand", "Everything I know about your business.", "/brand"],
              ].map(([label, text, href]) => (
                <Link key={href} href={href}>
                  <strong>{label}</strong>
                  <p>{text}</p>
                  <Icon name="chevron" />
                </Link>
              ))}
            </div>
            <p>Your content, settings and connected accounts are still here.</p>
          </>
        ) : (
          <div className="chat-welcome">
            <Logo />
            <h2>What should we work on?</h2>
            <p>Ask Relay for an ad, a campaign, or anything about Slowlane.</p>
          </div>
        )}
      </div>
      <div className="home-composer">
        <Notice />
        <Composer />
      </div>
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
