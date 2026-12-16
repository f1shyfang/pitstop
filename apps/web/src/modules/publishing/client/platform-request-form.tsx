"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { ApiError, useWorkspaceApi } from "@/lib/client/api-fetch";

const path = "/api/publishing/workspaces/:workspaceId/requests";
const platforms = [
  "tiktok",
  "instagram",
  "youtube",
  "linkedin",
  "other",
] as const;
const platformSchema = z.enum(platforms);
const receiptSchema = z.object({
  id: z.uuid(),
  commandKey: z.uuid(),
  saved: z.literal(true),
  sent: z.literal(false),
});
const recentSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.uuid(),
        platform: platformSchema,
        createdAt: z.iso.datetime(),
        sent: z.literal(false),
      }),
    )
    .max(5)
    .refine(
      (items) => new Set(items.map((item) => item.id)).size === items.length,
    ),
});
type Intent = { body: string; key: string; phase: "pending" | "uncertain" };
function validText(value: string, multiline: boolean) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
    if (
      (code < 32 || (code >= 127 && code <= 159)) &&
      !(multiline && [9, 10, 13].includes(code))
    )
      return false;
    if (!multiline && [0x2028, 0x2029].includes(code)) return false;
  }
  return true;
}

export function PlatformRequestForm({
  open,
  current,
  notify,
}: {
  open: boolean;
  current: () => boolean;
  notify: (message: string) => void;
}) {
  const { request } = useWorkspaceApi();
  const [platform, setPlatform] = useState<(typeof platforms)[number]>("other");
  const [otherName, setOtherName] = useState("");
  const [details, setDetails] = useState("");
  const [intent, setIntent] = useState<Intent | null>(null);
  const intentRef = useRef<Intent | null>(null);
  const [message, setMessage] = useState("");
  const [history, setHistory] = useState<z.infer<typeof recentSchema>["items"]>(
    [],
  );
  const [historyState, setHistoryState] = useState<
    "idle" | "loading" | "ready" | "error"
  >("idle");
  const live = useRef(true),
    sequence = useRef(0),
    readController = useRef<AbortController | null>(null),
    writeController = useRef<AbortController | null>(null);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      sequence.current++;
      readController.current?.abort();
      writeController.current?.abort();
    };
  }, []);
  const load = useCallback(async () => {
    if (!live.current || !current()) return;
    const ticket = ++sequence.current;
    readController.current?.abort();
    const controller = new AbortController();
    readController.current = controller;
    setHistoryState("loading");
    try {
      const data = recentSchema.parse(
        await request<unknown>(path, { signal: controller.signal }),
      );
      if (
        !live.current ||
        !current() ||
        ticket !== sequence.current ||
        controller.signal.aborted
      )
        return;
      setHistory(data.items);
      setHistoryState("ready");
    } catch {
      if (
        live.current &&
        current() &&
        ticket === sequence.current &&
        !controller.signal.aborted
      )
        setHistoryState("error");
    }
  }, [request, current]);
  useEffect(() => {
    if (open) void load();
    return () => {
      sequence.current++;
      readController.current?.abort();
    };
  }, [open, load]);
  const save = async (command: Intent) => {
    if (!live.current || !current()) return;
    const pending = { ...command, phase: "pending" as const };
    intentRef.current = pending;
    setIntent(pending);
    setMessage("");
    const controller = new AbortController();
    writeController.current = controller;
    const valid = () =>
      live.current &&
      current() &&
      intentRef.current === pending &&
      !controller.signal.aborted;
    try {
      const receipt = receiptSchema.parse(
        await request<unknown>(path, {
          method: "POST",
          body: pending.body,
          signal: controller.signal,
        }),
      );
      if (!valid()) return;
      if (receipt.commandKey !== pending.key) throw Error("Unverified receipt");
      intentRef.current = null;
      setIntent(null);
      setDetails("");
      setOtherName("");
      const notice = "Platform request saved. Nothing was sent.";
      setMessage(notice);
      notify(notice);
      void load();
    } catch (error) {
      if (!valid()) return;
      if (
        error instanceof ApiError &&
        error.code === "VALIDATION_ERROR" &&
        error.status === 400
      ) {
        intentRef.current = null;
        setIntent(null);
        setMessage(
          "The request was refused. Check the platform name and details, then save your corrections.",
        );
      } else {
        const uncertain = { ...pending, phase: "uncertain" as const };
        intentRef.current = uncertain;
        setIntent(uncertain);
      }
    } finally {
      if (writeController.current === controller)
        writeController.current = null;
    }
  };
  const name = otherName.trim(),
    text = details.trim();
  const acceptable = Boolean(
    text.length >= 1 &&
      text.length <= 1000 &&
      validText(details, true) &&
      (platform !== "other" ||
        (name.length >= 1 &&
          name.length <= 100 &&
          validText(otherName, false))),
  );
  if (!open)
    return intent ? (
      <p role="status">
        {intent.phase === "pending"
          ? "Saving the platform request."
          : "The platform request outcome is unknown. Reopen the form to recover it."}
      </p>
    ) : null;
  return (
    <section className="section-space" aria-label="Platform request">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!acceptable || intentRef.current || !current()) return;
          const key = crypto.randomUUID();
          void save({
            key,
            phase: "pending",
            body: JSON.stringify({
              commandKey: key,
              platform,
              ...(platform === "other" ? { otherName: name } : {}),
              details: text,
            }),
          });
        }}
      >
        <label>
          Platform
          <select
            value={platform}
            disabled={Boolean(intent)}
            onChange={(event) => {
              const value = platformSchema.safeParse(event.target.value);
              if (value.success) setPlatform(value.data);
            }}
          >
            {platforms.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
        {platform === "other" && (
          <label>
            Platform name
            <input
              required
              maxLength={100}
              value={otherName}
              disabled={Boolean(intent)}
              onChange={(event) => setOtherName(event.target.value)}
            />
          </label>
        )}
        <label>
          What do you need?
          <textarea
            required
            maxLength={1000}
            value={details}
            disabled={Boolean(intent)}
            onChange={(event) => setDetails(event.target.value)}
          />
        </label>
        {!acceptable && (details || otherName) && (
          <p>
            Use a platform name on one line and 1–1000 characters of details.
            Remove unsupported control characters.
          </p>
        )}
        <button
          className="button dark"
          type="submit"
          disabled={Boolean(intent) || !acceptable}
        >
          {intent?.phase === "pending" ? "Saving…" : "Save request"}
        </button>
      </form>
      {message && <p role="status">{message}</p>}
      {intent?.phase === "uncertain" && (
        <div role="status">
          <p>
            The platform request outcome is unknown. Retry the exact request or
            stop retrying. A new save could create a duplicate. Recovery here
            lasts until this page is left.
          </p>
          <button
            type="button"
            onClick={() => {
              const pending = intentRef.current;
              if (pending?.phase === "uncertain") void save(pending);
            }}
          >
            Retry exact platform request
          </button>
          <button
            type="button"
            onClick={() => {
              if (intentRef.current?.phase !== "uncertain") return;
              intentRef.current = null;
              setIntent(null);
              setMessage(
                "The previous save remains unconfirmed. Check recent requests before deliberately saving a new request. A new save could create a duplicate.",
              );
            }}
          >
            Stop retrying this request
          </button>
        </div>
      )}
      <section aria-label="Recent platform requests">
        <h3>Recent platform requests</h3>
        {historyState === "loading" && (
          <p role="status">Loading recent requests…</p>
        )}
        {historyState === "error" && (
          <p role="status">
            Recent requests could not be loaded. Retry the read to check saved
            requests.
          </p>
        )}
        {historyState === "ready" &&
          (history.length ? (
            <ul>
              {history.map((item) => (
                <li key={item.id}>
                  {item.platform === "other" ? "Other platform" : item.platform}{" "}
                  · <time dateTime={item.createdAt}>{item.createdAt}</time> ·
                  saved, nothing sent
                </li>
              ))}
            </ul>
          ) : (
            <p>No recent platform requests.</p>
          ))}
        <button
          type="button"
          disabled={historyState === "loading"}
          onClick={() => void load()}
        >
          Refresh recent platform requests
        </button>
        <p>
          Shows your five most recent saved requests. A matching platform alone
          cannot confirm an uncertain save.
        </p>
      </section>
    </section>
  );
}
