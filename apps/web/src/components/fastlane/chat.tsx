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
  chatUpdatedEvent,
  createChat,
  listChats,
  loadChat,
  migrateBrowserChats,
  notifyChatsChanged,
} from "./chat-client";
import { LibraryAnswer } from "./library-answer";
import { Button, GuidoAvatar, Icon, PageHeader, useStored } from "./ui";

function MessageComposer({
  onSend,
  busy = false,
  onStop,
  large = false,
  disabled = false,
  initialLibrary = false,
  initialXPost = false,
}: {
  onSend: (text: string) => undefined | boolean | Promise<undefined | boolean>;
  busy?: boolean;
  onStop?: () => void;
  large?: boolean;
  disabled?: boolean;
  initialLibrary?: boolean;
  initialXPost?: boolean;
}) {
  const [message, setMessage] = useState("");
  const [tool, setTool] = useState(large ? "Image" : "");
  const [useLibrary, setUseLibrary] = useState(initialLibrary || initialXPost);
  const [xPost, setXPost] = useState(initialXPost);
  const [sending, setSending] = useState(false);
  const submit = async () => {
    if (!message.trim() || busy || disabled || sending) return;
    setSending(true);
    try {
      const sent = await onSend(
        useLibrary
          ? `/posts ${xPost ? "Find reference X posts for: " : ""}${message.trim()}`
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
          maxLength={xPost ? 1967 : useLibrary ? 2000 : 11980}
          disabled={disabled || sending}
          placeholder={
            xPost
              ? "What should your X post be about?"
              : "Ask Guido for an ad, a campaign, or anything about Pitstop"
          }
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
              setXPost(false);
              setTool(tool === name ? "" : name);
            }}
          >
            <i />
            {name}
          </button>
        ))}
        <button
          type="button"
          className={`button pill ${xPost ? "tool-selected" : ""}`}
          aria-pressed={xPost}
          disabled={busy || sending}
          onClick={() => {
            setXPost(!xPost);
            setUseLibrary(!xPost);
            setTool("");
          }}
        >
          X post
        </button>
        <button
          type="button"
          className={`button pill ${useLibrary && !xPost ? "tool-selected" : ""}`}
          aria-pressed={useLibrary && !xPost}
          onClick={() => {
            setUseLibrary(xPost || !useLibrary);
            setXPost(false);
            setTool("");
          }}
          disabled={busy || sending}
        >
          Post library
        </button>
        {useLibrary && (
          <p role="status">
            {xPost
              ? "Find a reference, confirm your company context, and draft three alternatives here in chat."
              : "Search your authorized X post library · up to two AI calls per question."}
          </p>
        )}
        <span className="keyboard-hint">
          <kbd>Enter</kbd> to send · <kbd>Shift</kbd> <kbd>Enter</kbd> new line
        </span>
      </div>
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
  const { user, isLoaded } = useUser();
  const [storedWorkspace] = useStored("workspace", "harbourhack");
  const workspace = suppliedWorkspace || storedWorkspace;
  const [error, setError] = useState("");
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <MessageComposer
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
    async (replace = true) => {
      try {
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
    [chat.id, workspace, setMessages],
  );
  refreshRef.current = refresh;
  useEffect(() => {
    const sync = () => {
      if (!active.current && document.visibilityState === "visible")
        void refresh(!lastError.current);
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
        {messages.map((message, index) => {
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
                  <LibraryAnswer
                    reply={reply}
                    messageId={message.id}
                    draftTopic={
                      messages
                        .slice(0, index)
                        .findLast((item) => item.role === "user")
                        ?.parts.filter((part) => part.type === "text")
                        .map((part) => part.text)
                        .join("")
                        .replace(/^\/posts\s*/i, "")
                        .replace(/^Find reference X posts for:\s*/i, "")
                        .replace(/^Find reference X posts for:\s*/i, "") ?? ""
                    }
                  />
                ) : (
                  message.parts
                    .filter((p) => p.type === "text")
                    .map((p) => p.text)
                    .join("")
                    .replace(/^\/posts\s*/i, "")
                    .replace(/^Find reference X posts for:\s*/i, "")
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
          busy={busy}
          initialXPost={
            !!chat.pending?.startsWith("/posts Find reference X posts for: ") ||
            !!chat.messages
              .findLast((m) => m.role === "user")
              ?.parts.some(
                (p) =>
                  p.type === "text" &&
                  p.text.startsWith("/posts Find reference X posts for: "),
              )
          }
          initialLibrary={
            [chat.messages.findLast((m) => m.role === "user")].some(
              (m) =>
                m?.role === "user" &&
                m.parts.some(
                  (p) => p.type === "text" && libraryQuestion(p.text) !== null,
                ),
            ) || !!chat.pending?.startsWith("/posts ")
          }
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
