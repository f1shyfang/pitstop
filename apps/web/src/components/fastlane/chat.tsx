"use client";

import { useChat } from "@ai-sdk/react";
import { useUser } from "@clerk/nextjs";
import { DefaultChatTransport } from "ai";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { libraryQuestion, libraryReply } from "@/modules/chat/library";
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
import { GuidoSuggestions } from "./guido-suggestions";
import { LibraryAnswer } from "./library-answer";
import { RelayUsage } from "./relay-usage";
import { Button, GuidoAvatar, Icon, PageHeader, useStored } from "./ui";

function MessageComposer({
  onSend,
  busy = false,
  onStop,
  large = false,
  disabled = false,
  initialLibrary = false,
  workspace,
  hasGoal,
}: {
  onSend: (text: string) => undefined | boolean | Promise<undefined | boolean>;
  busy?: boolean;
  onStop?: () => void;
  large?: boolean;
  disabled?: boolean;
  initialLibrary?: boolean;
  workspace?: string;
  hasGoal?: boolean;
}) {
  const [message, setMessage] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const [tool, setTool] = useState(large ? "Image" : "");
  const [useLibrary, setUseLibrary] = useState(initialLibrary);
  const [sending, setSending] = useState(false);
  const limit = useLibrary ? 2000 : 11980;
  const outgoing = (value: string) =>
    useLibrary
      ? `/posts ${value.trim()}`
      : tool
        ? `${tool}: ${value.trim()}`
        : value.trim();
  // A library question can also come from a typed /posts command or
  // the combined draft and suggestion. Match the server before saving.
  const validQuestion = (value: string) => {
    const question = libraryQuestion(outgoing(value));
    return (
      question === null || (question.length > 0 && question.length <= 2000)
    );
  };
  const invalid = Boolean(message.trim()) && !validQuestion(message);
  const submit = async () => {
    if (!message.trim() || invalid || busy || disabled || sending) return;
    setSending(true);
    try {
      const sent = await onSend(outgoing(message));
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
          ref={input}
          maxLength={limit}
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
            disabled={disabled || sending || !message.trim() || invalid}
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
      {invalid && (
        <p role="alert">
          Ask the post library a question of up to 2,000 characters.
        </p>
      )}
      {workspace && (
        <GuidoSuggestions
          workspace={workspace}
          hasGoal={hasGoal}
          task={
            useLibrary || (!tool && /^\/posts(?:\s|$)/i.test(message.trim()))
              ? "library"
              : tool
          }
          canInsert={validQuestion}
          message={message}
          limit={limit}
          disabled={disabled || busy || sending}
          onInsert={(value) => {
            setMessage(value);
            input.current?.focus();
          }}
        />
      )}
      <RelayUsage busy={busy || sending} />
    </form>
  );
}

export function Composer({
  large = false,
  workspace: suppliedWorkspace,
  hasGoal,
}: {
  large?: boolean;
  workspace?: string;
  hasGoal?: boolean;
}) {
  const router = useRouter();
  const { user, isLoaded } = useUser();
  const [storedWorkspace] = useStored("workspace", "harbourhack");
  const workspace = suppliedWorkspace || storedWorkspace;
  const [error, setError] = useState("");
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <MessageComposer
        key={JSON.stringify([user?.id, workspace])}
        workspace={isLoaded && user ? suppliedWorkspace : undefined}
        hasGoal={hasGoal}
        large={large}
        disabled={!isLoaded}
        onSend={async (text) => {
          if (!user) {
            router.push("/sign-in");
            return false;
          }
          try {
            const chat = await createChat(workspace, text);
            notifyChatsChanged();
            router.push(`/home/${chat.id}`);
          } catch (error) {
            setError(
              error instanceof Error
                ? error.message
                : "Chat couldn't be saved. Please try again.",
            );
            return false;
          }
        }}
      />
    </>
  );
}

export function RecentChats({ workspace }: { workspace: string }) {
  const { user } = useUser();
  const scope = `${user?.id}:${workspace}`;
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
      if (!user || loading) return;
      loading = true;
      try {
        const warning = await migrateBrowserChats(user.id, workspace);
        const chats = await listChats(workspace);
        if (!cancelled) setSnapshot({ scope, chats, warning });
      } catch {
        if (!cancelled)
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
  }, [user, workspace, scope]);
  const current = snapshot.scope === scope ? snapshot : undefined;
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
  const { user, isLoaded } = useUser();
  const scope = `${user?.id}:${workspace}`;
  const [loaded, setLoaded] = useState<{
    scope: string;
    id: string;
    chat?: SavedChat;
    error?: string;
  } | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!user || id === "new" || id === "welcome") return;
    void (async () => {
      try {
        await migrateBrowserChats(user.id, workspace);
        const chat = await loadChat(id, workspace);
        if (!cancelled) setLoaded({ scope, id, chat });
      } catch (error) {
        if (!cancelled)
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
  }, [user, scope, id, workspace]);
  if (
    !isLoaded ||
    (user &&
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
  if (!user || !loaded?.chat)
    return (
      <div className="thread-body">
        <h2>Chat unavailable</h2>
        <p>{loaded?.error || "This chat may be in another workspace."}</p>
        <Button href="/home/new">Start a chat</Button>
      </div>
    );
  return (
    <LiveChat key={`${scope}:${id}`} workspace={workspace} chat={loaded.chat} />
  );
}

function LiveChat({ workspace, chat }: { workspace: string; chat: SavedChat }) {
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
      prepareSendMessagesRequest: ({ messages, trigger }) => ({
        body: {
          id: chat.id,
          workspace,
          version: version.current,
          trigger,
          message: messages.findLast((m) => m.role === "user"),
        },
      }),
    }),
    throttle: 80,
    onFinish: async ({ isError }) => {
      active.current = false;
      await refreshRef.current(!isError);
      notifyChatsChanged();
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
          setSyncError("");
          return;
        }
        const saved = await loadChat(chat.id, workspace);
        version.current = saved.version;
        setCurrent(saved);
        setSyncError("");
        if (replace && !active.current) setMessages(saved.messages);
      } catch {
        setSyncError(
          "Couldn't sync this chat. Your saved history is safe; try refreshing.",
        );
      }
    },
    [chat.id, workspace, setMessages, current.busy],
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
      if (started.current) return;
      started.current = true;
      void sendMessage({ text: pending });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [chat.pending, chat.busy, sendMessage]);
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (messages.length || busy)
      bottom.current?.scrollIntoView({ block: "nearest" });
  }, [messages, busy]);
  return (
    <>
      <PageHeader title={current.title}>
        <Button href="/home/new">New chat</Button>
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
          workspace={workspace}
          busy={busy}
          disabled={(!busy && current.busy) || !!syncError}
          onStop={() => void stop()}
          onSend={(text) => {
            clearError();
            void sendMessage({ text });
            return undefined;
          }}
        />
      </div>
    </>
  );
}
