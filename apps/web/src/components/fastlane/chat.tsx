"use client";

import { useChat } from "@ai-sdk/react";
import { useAuth, useUser } from "@clerk/nextjs";
import { DefaultChatTransport } from "ai";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { libraryReply } from "@/modules/chat/library";
import type { ChatSummary, SavedChat } from "@/modules/chat/model";
import {
  chatChanged,
  chatUpdatedEvent,
  createChat,
  listChats,
  loadChat,
  migrateBrowserChats,
  notifyChatsChanged,
} from "./chat-client";
import { LibraryAnswer } from "./library-answer";
import { RelayUsage } from "./relay-usage";
import { Button, GuidoAvatar, Icon, PageHeader, useStored } from "./ui";

/** Personal history retains its legacy named collection; Identity is a view fence,
 * never a conversion of those records into workspace-owned Planning data. */
function usePersonalChatScope(collection: string) {
  const identity = useWorkspace(),
    auth = useAuth(),
    { user, isLoaded } = useUser();
  const ready =
    identity.status === "ready" &&
    Boolean(
      identity.actor?.id &&
        identity.selectedWorkspace?.id &&
        user?.id &&
        auth.userId === user.id &&
        isLoaded &&
        auth.isLoaded &&
        auth.isSignedIn &&
        auth.sessionId,
    );
  const key = JSON.stringify([
    identity.status,
    identity.actor?.id,
    identity.selectedWorkspace?.id,
    identity.generation,
    identity.selectedWorkspace?.role,
    user?.id,
    auth.userId,
    auth.sessionId,
    ready,
    collection,
  ]);
  const latest = useRef({ key, identity });
  latest.current = { key, identity };
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const isCurrent = useCallback(() => {
    if (!mounted.current || !ready || latest.current.key !== key) return false;
    const captured = latest.current.identity,
      current = captured.current();
    return (
      current.status === "ready" &&
      current.actor?.id === captured.actor?.id &&
      current.selectedWorkspace?.id === captured.selectedWorkspace?.id &&
      current.generation === captured.generation &&
      current.selectedWorkspace?.role === captured.selectedWorkspace?.role
    );
  }, [key, ready]);
  return { key, isCurrent, ready, userId: user?.id, isLoaded };
}

export function PersonalGuido({ workspace }: { workspace: string }) {
  return (
    <>
      <PageHeader title="Personal Guido and post library" />
      <p>
        Personal conversations and post library answers are separate from
        workspace Planning chats. This older history uses the named collection “
        {workspace}”.
      </p>
      <Link href="/home/new">Start a workspace Planning chat</Link>
      <Composer workspace={workspace} />
      <section aria-label="Personal chat history">
        <h2>Personal chats</h2>
        <RecentChats workspace={workspace} />
      </section>
    </>
  );
}

function MessageComposer({
  onSend,
  busy = false,
  onStop,
  large = false,
  disabled = false,
  initialLibrary = false,
}: {
  onSend: (text: string) => undefined | boolean | Promise<undefined | boolean>;
  busy?: boolean;
  onStop?: () => void;
  large?: boolean;
  disabled?: boolean;
  initialLibrary?: boolean;
}) {
  const [message, setMessage] = useState("");
  const [tool, setTool] = useState(large ? "Image" : "");
  const [useLibrary, setUseLibrary] = useState(initialLibrary);
  const [sending, setSending] = useState(false);
  const submit = async () => {
    if (!message.trim() || busy || disabled || sending) return;
    setSending(true);
    try {
      const sent = await onSend(
        useLibrary
          ? `/posts ${message.trim()}`
          : tool
            ? `${tool}: ${message.trim()}`
            : message.trim(),
      );
      if (sent !== false) setMessage("");
    } finally {
      setSending(false);
    }
  };
  return (
    <form
      className={`composer ${large ? "large" : ""}`}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="message-input">
        <textarea
          aria-label="Message Guido"
          rows={large ? 3 : 1}
          value={message}
          maxLength={useLibrary ? 2000 : 11980}
          disabled={disabled || sending}
          placeholder="Ask Guido for an ad, a campaign, or anything about Pitstop"
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              submit();
            }
          }}
        />
        {busy ? (
          <button type="button" className="button" onClick={onStop}>
            Stop
          </button>
        ) : (
          <button
            type="submit"
            className="icon-button"
            aria-label="Send"
            disabled={disabled || sending || !message.trim()}
          >
            <Icon name="send" />
          </button>
        )}
      </div>
      <div className="composer-tools">
        {["Image", "Video", "Script", "Campaign"].map((name) => (
          <button
            className={`button pill ${tool === name ? "tool-selected" : ""}`}
            type="button"
            key={name}
            aria-pressed={tool === name}
            onClick={() => {
              setUseLibrary(false);
              setTool(tool === name ? "" : name);
            }}
          >
            <i />
            {name}
          </button>
        ))}
        <button
          type="button"
          className={`button pill ${useLibrary ? "tool-selected" : ""}`}
          aria-pressed={useLibrary}
          onClick={() => {
            setUseLibrary(!useLibrary);
            setTool("");
          }}
          disabled={busy || sending}
        >
          Post library
        </button>
        <p className="keyboard-hint" role="status">
          {useLibrary
            ? "Use library sources for this message."
            : "Guido searches your library when relevant and keeps cited context for follow-ups."}
        </p>
        <span className="keyboard-hint">
          <kbd>Enter</kbd> to send · <kbd>Shift</kbd> <kbd>Enter</kbd> new line
        </span>
      </div>
      <RelayUsage busy={busy || sending} />
    </form>
  );
}

export function Composer({
  large = false,
  workspace: suppliedWorkspace,
}: {
  large?: boolean;
  workspace?: string;
}) {
  const router = useRouter();
  const [storedWorkspace] = useStored("workspace", "harbourhack");
  const workspace = suppliedWorkspace || storedWorkspace;
  const scope = usePersonalChatScope(workspace);
  const [failure, setFailure] = useState<{
    scope: string;
    message: string;
  } | null>(null);
  const error = failure?.scope === scope.key ? failure.message : "";
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <MessageComposer
        key={scope.key}
        large={large}
        disabled={!scope.ready}
        onSend={async (text) => {
          if (!scope.isCurrent()) return false;
          setFailure(null);
          try {
            const chat = await createChat(workspace, text);
            if (!scope.isCurrent()) return false;
            notifyChatsChanged();
            if (scope.isCurrent()) router.push(`/home/${chat.id}`);
          } catch (error) {
            if (!scope.isCurrent()) return false;
            setFailure({
              scope: scope.key,
              message:
                error instanceof Error
                  ? error.message
                  : "Chat couldn't be saved. Please try again.",
            });
            return false;
          }
        }}
      />
    </>
  );
}

export function RecentChats({ workspace }: { workspace: string }) {
  const personal = usePersonalChatScope(workspace);
  const { userId } = personal;
  const scope = personal.key;
  const [snapshot, setSnapshot] = useState<{
    scope: string;
    chats: ChatSummary[];
    error?: string;
    warning?: string;
  }>({ scope: "", chats: [] });
  useEffect(() => {
    let cancelled = false;
    let loading = false;
    const refresh = async () => {
      if (!userId || loading || !personal.isCurrent()) return;
      loading = true;
      try {
        const warning = await migrateBrowserChats(userId, workspace, {
          key: scope,
          isCurrent: personal.isCurrent,
        });
        if (cancelled || !personal.isCurrent()) return;
        const chats = await listChats(workspace);
        if (!cancelled && personal.isCurrent())
          setSnapshot({ scope, chats, warning });
      } catch {
        if (!cancelled && personal.isCurrent())
          setSnapshot((previous) => ({
            scope,
            chats: previous.scope === scope ? previous.chats : [],
            error: "Couldn't load recent chats.",
          }));
      } finally {
        loading = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 10000);
    window.addEventListener(chatUpdatedEvent, refresh);
    window.addEventListener("focus", refresh);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener(chatUpdatedEvent, refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [userId, workspace, scope, personal.isCurrent]);
  const current =
    personal.ready && snapshot.scope === scope ? snapshot : undefined;
  return (
    <>
      {current?.error && <p role="status">{current.error}</p>}
      {current?.warning && <p role="status">{current.warning}</p>}
      {current?.chats.slice(0, 8).map((chat) => (
        <Link
          href={`/home/${chat.id}`}
          key={chat.id}
          className="saved-chat-link"
        >
          <span>{chat.title}</span>
          <p>{chat.preview}</p>
        </Link>
      ))}
    </>
  );
}

export function ChatThread({
  id,
  workspace,
  welcome,
}: {
  id: string;
  workspace: string;
  welcome?: React.ReactNode;
}) {
  const personal = usePersonalChatScope(workspace);
  const { userId, isLoaded } = personal;
  const scope = personal.key;
  const [loaded, setLoaded] = useState<{
    scope: string;
    id: string;
    chat?: SavedChat;
    error?: string;
  } | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!userId || !personal.ready || id === "new" || id === "welcome") return;
    void (async () => {
      try {
        await migrateBrowserChats(userId, workspace, {
          key: scope,
          isCurrent: personal.isCurrent,
        });
        if (cancelled || !personal.isCurrent()) return;
        const chat = await loadChat(id, workspace);
        if (!cancelled && personal.isCurrent()) setLoaded({ scope, id, chat });
      } catch (error) {
        if (!cancelled && personal.isCurrent())
          setLoaded({
            scope,
            id,
            error: error instanceof Error ? error.message : "Chat unavailable.",
          });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, scope, id, workspace, personal.ready, personal.isCurrent]);
  if (
    !isLoaded ||
    !personal.ready ||
    (userId &&
      id !== "new" &&
      id !== "welcome" &&
      (loaded?.scope !== scope || loaded.id !== id))
  )
    return <p role="status">Loading chat…</p>;
  if (id === "new" || id === "welcome")
    return (
      <>
        <PageHeader
          title={id === "welcome" ? "Welcome to the new Pitstop" : "New chat"}
        />
        <div className="thread-body">
          {welcome || (
            <div className="chat-welcome">
              <GuidoAvatar size={72} />
              <h2>What should we work on?</h2>
              <p>Ask Guido for an ad, a campaign, or a script.</p>
            </div>
          )}
        </div>
        <div className="home-composer">
          <Composer workspace={workspace} />
        </div>
      </>
    );
  if (!userId || !loaded?.chat)
    return (
      <div className="thread-body">
        <h2>Chat unavailable</h2>
        <p>{loaded?.error || "This chat may be in another workspace."}</p>
        <Button href="/home/personal">Start a personal chat</Button>
      </div>
    );
  return (
    <LiveChat
      key={`${scope}:${id}`}
      workspace={workspace}
      chat={loaded.chat}
      isCurrent={personal.isCurrent}
    />
  );
}

function LiveChat({
  workspace,
  chat,
  isCurrent,
}: {
  workspace: string;
  chat: SavedChat;
  isCurrent: () => boolean;
}) {
  const [current, setCurrent] = useState(chat);
  const version = useRef(chat.version);
  const active = useRef(false);
  const refreshRef = useRef<(replace?: boolean) => Promise<void>>(
    async () => {},
  );
  const [syncError, setSyncError] = useState("");
  const {
    messages,
    sendMessage,
    status,
    stop,
    error,
    regenerate,
    clearError,
    setMessages,
  } = useChat({
    id: chat.id,
    messages: chat.messages,
    transport: new DefaultChatTransport({
      api: "/api/chat",
      prepareSendMessagesRequest: ({ messages, trigger }) => {
        if (!isCurrent()) throw new Error("Personal chat scope changed.");
        return {
          body: {
            id: chat.id,
            workspace,
            version: version.current,
            trigger,
            message: messages.findLast((m) => m.role === "user"),
          },
        };
      },
    }),
    throttle: 80,
    onFinish: async ({ isError }) => {
      active.current = false;
      if (!isCurrent()) return;
      await refreshRef.current(!isError);
      if (isCurrent()) notifyChatsChanged();
    },
    onError: () => {
      active.current = false;
      void refreshRef.current(false);
    },
  });
  const busy = status === "submitted" || status === "streaming";
  const lastError = useRef(error);
  lastError.current = error;
  active.current = busy;
  const refresh = useCallback(
    async (replace = true, checkVersion = false) => {
      if (!isCurrent()) return;
      try {
        if (
          checkVersion &&
          !(await chatChanged(
            chat.id,
            workspace,
            version.current,
            current.busy,
          ))
        ) {
          if (isCurrent()) setSyncError("");
          return;
        }
        if (!isCurrent()) return;
        const saved = await loadChat(chat.id, workspace);
        if (!isCurrent()) return;
        version.current = saved.version;
        setCurrent(saved);
        setSyncError("");
        if (replace && !active.current) setMessages(saved.messages);
      } catch {
        if (!isCurrent()) return;
        setSyncError(
          "Couldn't sync this chat. Your saved history is safe; try refreshing.",
        );
      }
    },
    [chat.id, workspace, setMessages, current.busy, isCurrent],
  );
  refreshRef.current = refresh;
  useEffect(() => {
    const sync = () => {
      if (!active.current && document.visibilityState === "visible")
        void refresh(!lastError.current, true);
    };
    const timer = window.setInterval(sync, current.busy ? 1000 : 10000);
    window.addEventListener("focus", sync);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", sync);
    };
  }, [refresh, current.busy]);
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !chat.pending || chat.busy) return;
    const pending = chat.pending;
    const timer = window.setTimeout(() => {
      if (started.current || !isCurrent()) return;
      started.current = true;
      void sendMessage({ text: pending });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [chat.pending, chat.busy, sendMessage, isCurrent]);
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (messages.length || busy)
      bottom.current?.scrollIntoView({ block: "nearest" });
  }, [messages, busy]);
  return (
    <>
      <PageHeader title={current.title}>
        <Button href="/home/personal">New personal chat</Button>
      </PageHeader>
      <div
        className="thread-body chat-messages"
        role="log"
        aria-label="Conversation with Guido"
        aria-busy={busy}
      >
        {messages.map((message) => {
          const reply = libraryReply(message);
          return (
            <article
              key={message.id}
              className={`chat-message chat-message-${message.role}`}
            >
              <strong className="senna-message-label">
                {message.role === "user" ? (
                  "You"
                ) : (
                  <>
                    <GuidoAvatar />
                    Guido
                  </>
                )}
              </strong>
              <div className="chat-message-text">
                {reply ? (
                  <LibraryAnswer reply={reply} messageId={message.id} />
                ) : (
                  message.parts
                    .filter((p) => p.type === "text")
                    .map((p) => p.text)
                    .join("")
                    .replace(/^\/posts\s*/i, "")
                )}
              </div>
            </article>
          );
        })}
        {status === "submitted" && <p role="status">Guido is thinking…</p>}
        {error && (
          <div className="chat-error" role="alert">
            <p>
              {error.message || "Guido couldn't respond. Please try again."}
            </p>
            <Button
              onClick={() => {
                if (!isCurrent()) return;
                clearError();
                void regenerate();
              }}
            >
              Try again
            </Button>
          </div>
        )}
        {syncError && <p role="alert">{syncError}</p>}
        {current.busy && !busy && (
          <p role="status">
            A reply is being saved. This conversation will update shortly.
          </p>
        )}
        <div ref={bottom} />
      </div>
      <div className="home-composer">
        <MessageComposer
          busy={busy}
          disabled={(!busy && current.busy) || !!syncError}
          onStop={() => void stop()}
          onSend={(text) => {
            if (!isCurrent()) return false;
            clearError();
            void sendMessage({ text });
            return undefined;
          }}
        />
      </div>
    </>
  );
}
