"use client";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { ApiError, useWorkspaceApi } from "@/lib/client/api-fetch";

type Intent = Readonly<{
  key: string;
  body: string;
  name: string;
  freshAllowed: boolean;
}>;
const createdResult = z.object({
  id: z.uuid(),
  revision: z.number().int().positive(),
  lifecycle: z.enum(["draft", "archived"]),
});

/** Only local draft creation. The server independently proves current owner,
 * actual original10 capacity and mutation. No media/provider consent is implied. */
export function CampaignDraftCreate({
  identityKey,
  scopeKey,
  disabled,
  onCreated,
  onStatus,
}: {
  identityKey: string;
  scopeKey: string;
  disabled: boolean;
  onCreated: (id: string) => void | Promise<void>;
  onStatus: (message: string) => void;
}) {
  const { request } = useWorkspaceApi();
  const intents = useRef(new Map<string, Intent>());
  const mounted = useRef(true);
  const epoch = useRef({ identityKey, scopeKey, request, value: 0 });
  if (
    epoch.current.identityKey !== identityKey ||
    epoch.current.scopeKey !== scopeKey ||
    epoch.current.request !== request
  ) {
    epoch.current = {
      identityKey,
      scopeKey,
      request,
      value: epoch.current.value + 1,
    };
  }
  const [name, setName] = useState({ identityKey, value: "" });
  const [, refresh] = useState(0);
  const [busyEpoch, setBusyEpoch] = useState<number | null>(null);
  const running = useRef<{ epoch: number } | null>(null);
  const active = intents.current.get(identityKey);
  const busy = busyEpoch === epoch.current.value;
  const visibleName =
    active?.name ?? (name.identityKey === identityKey ? name.value : "");
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      epoch.current.value++;
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      disabled ||
      running.current?.epoch === epoch.current.value ||
      !visibleName.trim()
    )
      return;
    const frame = epoch.current;
    const frameValue = frame.value;
    const valid = () =>
      mounted.current && epoch.current === frame && frame.value === frameValue;
    const retained =
      intents.current.get(identityKey) ??
      Object.freeze({
        key: crypto.randomUUID(),
        body: JSON.stringify({ name: visibleName.trim() }),
        name: visibleName.trim(),
        freshAllowed: false,
      });
    intents.current.set(identityKey, retained);
    refresh((value) => value + 1);
    const invocation = { epoch: frame.value };
    running.current = invocation;
    setBusyEpoch(frame.value);
    let createdId: string | undefined;
    try {
      const response = await frame.request<unknown>(
        "/api/advertising/:workspaceId/campaigns",
        {
          method: "POST",
          headers: { "Idempotency-Key": retained.key },
          body: retained.body,
        },
      );
      const created = createdResult.safeParse(response);
      if (!created.success) throw new Error("unverified_response");
      if (!valid()) return;
      intents.current.delete(identityKey);
      setName({ identityKey, value: "" });
      refresh((value) => value + 1);
      onStatus("Offline draft saved. No ad account or provider call was used.");
      createdId = created.data.id;
    } catch (error) {
      if (!valid()) return;
      const freshAllowed =
        error instanceof ApiError &&
        error.code === "RATE_LIMITED" &&
        error.status === 429 &&
        error.fields?.adsCampaignCreate === "fresh_request_required";
      intents.current.set(
        identityKey,
        Object.freeze({ ...retained, freshAllowed }),
      );
      refresh((value) => value + 1);
      onStatus(
        error instanceof ApiError
          ? `${error.message} Retry keeps the original draft request.`
          : "The save response could not be verified. Retry the original draft request.",
      );
    } finally {
      if (running.current === invocation) running.current = null;
      if (valid()) setBusyEpoch(null);
    }
    if (createdId && valid()) {
      try {
        await onCreated(createdId);
      } catch {
        if (valid())
          onStatus(
            "The draft was saved, but its current view could not be loaded. Reload the draft list.",
          );
      }
    }
  }
  function startDifferent() {
    if (disabled || busy || !active?.freshAllowed) return;
    intents.current.delete(identityKey);
    setName({ identityKey, value: "" });
    refresh((value) => value + 1);
    onStatus(
      "The prior save was not admitted. Enter a new draft name for a separate request.",
    );
  }
  return (
    <form onSubmit={submit}>
      <label htmlFor="advertising-campaign-name">New campaign draft</label>
      <input
        id="advertising-campaign-name"
        maxLength={120}
        value={visibleName}
        disabled={disabled || Boolean(active)}
        onChange={(event) =>
          setName({ identityKey, value: event.target.value })
        }
        placeholder="Campaign name"
      />
      <button type="submit" disabled={disabled || busy || !visibleName.trim()}>
        {busy
          ? "Saving…"
          : active
            ? "Retry original draft"
            : "Create offline draft"}
      </button>
      {active && !busy && (
        <p>
          {active.freshAllowed
            ? "That save was not admitted because campaign capacity is full."
            : "The last save is unconfirmed. Retry it before creating another draft."}
        </p>
      )}
      {active?.freshAllowed && (
        <button
          type="button"
          disabled={disabled || busy}
          onClick={startDifferent}
        >
          Start a different draft
        </button>
      )}
    </form>
  );
}
