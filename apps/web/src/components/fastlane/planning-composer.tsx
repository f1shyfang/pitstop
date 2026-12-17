"use client";

import { useAuth } from "@clerk/nextjs";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useLayoutEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { ApiError } from "@/lib/client/api-fetch";
import {
  idempotencyKey,
  usePlanningFetch,
} from "@/modules/planning/client/api";
import { isPlanningRequestBodyTooLarge } from "@/modules/planning/client/path";
import { isUuid } from "@/modules/planning/domain/contracts";
import { Icon } from "./ui";
import {
  ChatMediaPicker,
  type MediaReference,
  SelectedChatMedia,
  type SelectedMedia,
  sameMediaReferences,
} from "./workspace-chat-media";

const tools = ["Image", "Video", "Script", "Campaign"] as const;
type Intent = "general" | Lowercase<(typeof tools)[number]>;
type Props = {
  large?: boolean;
  threadId?: string | null;
  onAccepted?: () => void | Promise<void>;
};
type Command = Readonly<{
  started: number;
  createKey: string;
  messageKey: string;
  text: string;
  intent: Intent;
  mediaRefs?: readonly MediaReference[];
  body: string;
}>;

function createdThread(data: unknown, workspace: string) {
  const thread = data as {
    id?: unknown;
    workspace_id?: unknown;
    version?: unknown;
    title?: unknown;
    changed?: unknown;
  } | null;
  if (
    !thread ||
    thread.workspace_id !== workspace ||
    !isUuid(thread.id) ||
    typeof thread.title !== "string" ||
    !Number.isSafeInteger(thread.version) ||
    Number(thread.version) < 1 ||
    typeof thread.changed !== "boolean"
  )
    throw Error("The new chat could not be verified.");
  return thread.id;
}

function savedMessage(
  data: unknown,
  workspace: string,
  target: string,
  command: Command,
) {
  const result = data as {
    message?: Record<string, unknown>;
    request?: Record<string, unknown>;
    changed?: unknown;
  } | null;
  const message = result?.message;
  const request = result?.request;
  return (
    typeof result?.changed === "boolean" &&
    isUuid(message?.id) &&
    isUuid(request?.id) &&
    message?.workspace_id === workspace &&
    message.thread_id === target.toLowerCase() &&
    message.role === "user" &&
    message.request_id === request?.id &&
    message.text === command.text &&
    message.intent === command.intent &&
    sameMediaReferences(message.media, command.mediaRefs ?? []) &&
    (!command.mediaRefs?.length ||
      (request?.state === "unavailable" &&
        (request.error_code ?? request.errorCode) ===
          "MEDIA_CONTEXT_UNAVAILABLE"))
  );
}

export function Composer(props: Props) {
  const identity = useWorkspace();
  const auth = useAuth();
  const path = usePathname();
  if (
    identity.status !== "ready" ||
    !identity.actor?.id ||
    !identity.selectedWorkspace?.id ||
    !auth.isLoaded ||
    !auth.isSignedIn ||
    !auth.sessionId
  )
    return null;
  const scope = JSON.stringify([
    path,
    props.threadId,
    identity.actor.id,
    identity.selectedWorkspace.id,
    identity.selectedWorkspace.role,
    identity.generation,
    auth.sessionId,
  ]);
  return <ScopedComposer key={scope} {...props} />;
}

function ScopedComposer({
  large = false,
  threadId: initialThreadId = null,
  onAccepted,
}: Props) {
  const planningFetch = usePlanningFetch("resource-denied");
  const identity = useWorkspace();
  const router = useRouter();
  const [selectedMedia, setSelectedMedia] = useState<SelectedMedia[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [intent, setIntent] = useState<Intent>("general");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<Command | null>(null);
  const [expired, setExpired] = useState(false);
  const [saved, setSaved] = useState("");
  const thread = useRef(initialThreadId);
  const inFlight = useRef<AbortController | null>(null);
  useLayoutEffect(
    () => () => {
      inFlight.current?.abort();
    },
    [],
  );
  const frozen = busy || pending !== null || Boolean(saved);
  const send = async (retry?: Command) => {
    const workspace = identity.selectedWorkspace?.id;
    if (
      !workspace ||
      inFlight.current ||
      saved ||
      (retry ? retry !== pending : pending !== null)
    )
      return;
    const text = message.trim();
    if (!text) return;
    const mediaRefs = selectedMedia.map(({ id, version }) => ({ id, version }));
    const body = JSON.stringify({
      text,
      intent,
      ...(mediaRefs.length ? { mediaRefs } : {}),
    });
    if (isPlanningRequestBodyTooLarge(body)) {
      setError(
        "This request is larger than the 16 KiB limit. Shorten the text and try again.",
      );
      return;
    }
    const now = Date.now();
    // Ordinary thread and message receipts expire after 24 hours.
    if (retry && (now < retry.started || now - retry.started >= 86_400_000)) {
      setExpired(true);
      setError(
        "The retry window has closed. Check your chat history before starting a new message.",
      );
      return;
    }
    const controller = new AbortController();
    function current() {
      const state = identity.current();
      return (
        !controller.signal.aborted &&
        state.status === "ready" &&
        state.actor?.id === identity.actor?.id &&
        state.selectedWorkspace?.id === workspace &&
        state.selectedWorkspace?.role === identity.selectedWorkspace?.role &&
        state.generation === identity.generation
      );
    }
    if (!current()) return;
    inFlight.current = controller;
    const command = retry ?? {
      text,
      intent,
      ...(mediaRefs.length ? { mediaRefs } : {}),
      body,
      started: now,
      createKey: idempotencyKey(),
      messageKey: idempotencyKey(),
    };
    const post = (path: string, key: string, data: string) =>
      planningFetch<unknown>(path, {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: data,
        signal: controller.signal,
      });
    setBusy(true);
    setPickerOpen(false);
    setError("");
    let uncertain = Boolean(retry);
    try {
      let target = thread.current;
      if (!target) {
        const receipt = await post(
          "/api/planning/threads",
          command.createKey,
          JSON.stringify({ title: "New chat" }),
        );
        if (!current()) return;
        target = createdThread(receipt, workspace);
        thread.current = target;
        // Recovering a chat creation does not replay a message. The first
        // message attempt can still be rejected without ambiguity.
        uncertain = false;
      }
      const result = await post(
        `/api/planning/threads/${encodeURIComponent(target)}/messages`,
        command.messageKey,
        command.body,
      );
      if (!current()) return;
      if (!savedMessage(result, workspace, target, command))
        throw Error("Message receipt did not match.");
      setPending(null);
      setMessage("");
      setSelectedMedia([]);
      setPickerOpen(false);
      if (!initialThreadId) setSaved(target);
      try {
        await onAccepted?.();
        if (current() && !initialThreadId)
          router.replace(`/home/planning/${target}`);
      } catch {
        if (current())
          setError(
            "Message saved. Refresh the chat to see the latest messages.",
          );
      }
    } catch (cause) {
      if (!current()) return;
      if (
        !uncertain &&
        cause instanceof ApiError &&
        [400, 401, 403, 404, 409, 413, 422, 429].includes(cause.status)
      ) {
        setPending(null);
        setError(cause.message);
      } else {
        setPending(command);
        setError(
          "We could not confirm the send. Retry the original message or check chat history first. A new send could create a duplicate.",
        );
      }
    } finally {
      inFlight.current = null;
      if (current()) setBusy(false);
    }
  };
  async function review() {
    if (!onAccepted || inFlight.current || !pending) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setBusy(true);
    try {
      await onAccepted();
    } catch {
      if (!controller.signal.aborted)
        setError(
          "Chat history could not be refreshed. The original send is still unconfirmed.",
        );
    } finally {
      inFlight.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  const selectIntent = (name: (typeof tools)[number]) => {
    const next = name.toLowerCase() as Intent;
    setIntent(intent === next ? "general" : next);
  };
  return (
    <div className={`composer ${large ? "large" : ""}`}>
      {intent !== "general" && (
        <span className="tool-chip">
          • {intent.charAt(0).toUpperCase() + intent.slice(1)}
          <button
            aria-label={`Remove ${intent} intent`}
            type="button"
            disabled={frozen}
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
          disabled={frozen}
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
            disabled={!message.trim() || frozen}
            onClick={() => void send()}
            aria-label="Send"
          >
            <Icon name="send" />
          </button>
        )}
      </div>
      <p className="muted">
        Messages and exact saved media references stay in this workspace. AI
        cannot use attached files; generation and Creative handoffs remain
        unavailable.
      </p>
      {!pickerOpen && (
        <SelectedChatMedia
          rows={selectedMedia}
          disabled={frozen}
          onChange={setSelectedMedia}
        />
      )}
      {pickerOpen && (
        <ChatMediaPicker
          selected={selectedMedia}
          disabled={frozen}
          onChange={setSelectedMedia}
          onClose={() => setPickerOpen(false)}
        />
      )}
      {error && (
        <p role="alert" className="inline-notice">
          {error}
        </p>
      )}
      {saved && <Link href={`/home/planning/${saved}`}>Open saved chat</Link>}
      {pending && (
        <div className="composer-tools">
          {!expired && (
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => void send(pending)}
            >
              Retry exact send
            </button>
          )}
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => {
              setPending(null);
              setError("");
              setExpired(false);
            }}
          >
            Edit as a new message
          </button>
          {initialThreadId
            ? onAccepted && (
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => void review()}
                >
                  Review saved chat
                </button>
              )
            : thread.current && (
                <Link href={`/home/planning/${thread.current}`}>
                  Review saved chat
                </Link>
              )}
        </div>
      )}
      <div className="composer-tools">
        <button
          type="button"
          className="button attach-button"
          disabled={frozen || pickerOpen}
          onClick={() => setPickerOpen(true)}
          aria-label="Attach saved media"
        >
          <Icon name="clip" size={17} /> Attach saved media
        </button>
        {tools.map((name) => (
          <button
            className={`button pill ${intent === name.toLowerCase() ? "tool-selected" : ""}`}
            type="button"
            key={name}
            disabled={frozen}
            aria-pressed={intent === name.toLowerCase()}
            onClick={() => selectIntent(name)}
          >
            <i />
            {name}
          </button>
        ))}
        {large ? (
          <button
            disabled={!message.trim() || frozen}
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
