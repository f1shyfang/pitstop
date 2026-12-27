"use client";

import { useAuth } from "@clerk/nextjs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { usePlanningFetch } from "../client/api";

const uuid = z.uuid();
const angleSchema = z.object({
  id: uuid,
  name: z.string().min(1),
  description: z.string(),
  version: z.number().int().positive(),
  active: z.boolean(),
  provenance: z.enum(["manual", "provider"]),
});
export type SuggestedPlanningAngle = z.infer<typeof angleSchema>;
const statusSchema = z.object({
  id: uuid,
  kind: z.literal("angle_suggestion"),
  audienceId: uuid,
  state: z.enum([
    "pending",
    "running",
    "succeeded",
    "failed",
    "unavailable",
    "denied",
    "cancelled",
  ]),
  version: z.number().int().positive(),
  attempt: z.number().int().nonnegative(),
  errorCode: z.string().nullable(),
  resultId: uuid.nullable(),
  canRetry: z.literal(false),
  canCancel: z.boolean(),
  createdAt: z.iso.datetime({ offset: true }),
});
type Status = z.infer<typeof statusSchema>;
const resultSchema = z
  .object({
    id: uuid,
    requestId: uuid,
    audienceId: uuid,
    adapterId: z.string().trim().min(1).max(256),
    modelId: z.string().trim().min(1).max(256),
    suggestions: z
      .array(
        z.object({
          index: z.number().int().min(0).max(4),
          name: z
            .string()
            .trim()
            .min(1)
            .refine((value) => [...value].length <= 120),
          description: z
            .string()
            .trim()
            .min(1)
            .refine((value) => [...value].length <= 2000),
          acceptedAngle: angleSchema.nullable(),
        }),
      )
      .length(5),
  })
  .refine(
    (value) =>
      new Set(value.suggestions.map((row) => row.index)).size === 5 &&
      new Set(
        value.suggestions.map((row) =>
          row.name.normalize("NFKC").toLowerCase(),
        ),
      ).size === 5,
  );
type Result = z.infer<typeof resultSchema>;
const markerSchema = z
  .object({
    protocol: z.literal("planning.angle-command.v1"),
    scope: z.string().max(2048),
    key: uuid,
    startedAt: z.number().int().nonnegative(),
    kind: z.enum(["request", "accept", "cancel"]),
    targetId: uuid.nullable(),
    requestId: uuid.nullable(),
    indices: z.array(z.number().int().min(0).max(4)).max(5),
  })
  .strict()
  .refine(
    (value) =>
      new Set(value.indices).size === value.indices.length &&
      (value.kind === "request"
        ? value.targetId === null &&
          value.requestId === null &&
          value.indices.length === 0
        : value.targetId !== null &&
          (value.kind === "accept"
            ? value.indices.length > 0 && value.requestId !== null
            : value.indices.length === 0 && value.requestId === null)),
  );
type Command = z.infer<typeof markerSchema> & {
  raw: string;
  reviewed: boolean;
};
const lifetime = 24 * 60 * 60 * 1000;
function verifiedStatus(value: unknown, audienceId: string, id?: string) {
  const parsed = statusSchema.parse(value);
  if (parsed.audienceId !== audienceId || (id && parsed.id !== id))
    throw Error("Angle status did not match this audience.");
  return parsed;
}
type Props = {
  campaignId: string;
  audienceId: string;
  disabled?: boolean;
  onAccepted: (angles: SuggestedPlanningAngle[]) => void;
};
const cancellationAvailable = (status: Status) =>
  status.state === "pending" && status.canCancel && status.errorCode === null;
function label(status: Status) {
  if (status.state === "succeeded" && !status.resultId)
    return "The request completed, but result evidence is incomplete. Refresh status before reviewing suggestions.";
  if (status.errorCode === "OUTCOME_UNKNOWN")
    return "Outcome unknown. Check status before another request.";
  if (status.state === "unavailable")
    return status.errorCode === "BILLING_UNAVAILABLE"
      ? "Funding is unavailable. This request has no generated suggestions."
      : "Angle generation is unavailable. This request has no generated suggestions.";
  return (
    {
      pending: "Angle request is pending.",
      running: "Angle request is running.",
      succeeded: "Five suggestions are ready for review.",
      failed:
        "Angle request failed. Check status before starting another request.",
      denied: "Angle request was denied.",
      cancelled: "Angle request was cancelled.",
    } as const
  )[status.state];
}
// The provider keeps clear stable for one auth epoch, including focus/online
// refreshes. Never use a page-global identity string for memory-only recovery.
function newRecovery() {
  return {
    active: new Map<string, string>(),
    retired: new Map<string, string>(),
  };
}
const recoveryBySession = new WeakMap<
  () => void,
  ReturnType<typeof newRecovery>
>();
function recoveryFor(binding: () => void) {
  if (!binding) return newRecovery();
  const existing = recoveryBySession.get(binding);
  if (existing) return existing;
  const recovery = newRecovery();
  recoveryBySession.set(binding, recovery);
  return recovery;
}
const unavailable =
  "Reload recovery is unavailable. Keep this page open for exact retries.";

export function AngleSuggestions(props: Props) {
  const workspace = useWorkspace(),
    auth = useAuth();
  const ready =
    workspace.status === "ready" &&
    !!workspace.actor?.id &&
    !!workspace.selectedWorkspace?.id &&
    auth.isLoaded &&
    auth.isSignedIn &&
    !!auth.sessionId &&
    uuid.safeParse(props.audienceId).success;
  const scope = JSON.stringify([
    workspace.actor?.id,
    workspace.selectedWorkspace?.id,
    workspace.selectedWorkspace?.role,
    auth.sessionId,
    props.campaignId,
    props.audienceId,
    ready,
  ]);
  return ready ? (
    <Suggestions
      key={JSON.stringify([scope, workspace.generation])}
      {...props}
      scope={scope}
    />
  ) : (
    <section aria-label="Angle suggestions">
      <p>Choose a saved audience to request angles.</p>
      <button className="button" type="button" disabled>
        Suggest 5 angles
      </button>
    </section>
  );
}
function Suggestions({ scope, ...props }: Props & { scope: string }) {
  const workspace = useWorkspace(),
    auth = useAuth(),
    request = usePlanningFetch();
  const requestRef = useRef(request);
  requestRef.current = request;
  // Archived audiences deny the automatic history read. Recheck membership
  // without remounting this draft and requesting the same history again.
  const readHistory = usePlanningFetch("resource-denied");
  const readHistoryRef = useRef(readHistory);
  readHistoryRef.current = readHistory;
  const propsRef = useRef(props);
  propsRef.current = props;
  const authRef = useRef(auth);
  authRef.current = auth;
  const actorId = workspace.actor?.id,
    workspaceId = workspace.selectedWorkspace?.id,
    generation = workspace.generation,
    role = workspace.selectedWorkspace?.role,
    sessionId = auth.sessionId;
  const alive = useRef(false),
    readFlight = useRef<object | null>(null),
    writeFlight = useRef<Command | null>(null),
    pendingRef = useRef<Command | null>(null);
  const conflictRef = useRef<Command | null>(null);
  const [retirable, setRetirable] = useState<Command | null>(null);
  const [lastReadAt, setLastReadAt] = useState(0);
  const [historyReady, setHistoryReady] = useState(false);
  const statusRef = useRef<Status | null>(null);
  const resultRef = useRef<Result | null>(null);
  const [history, setHistory] = useState<Status[]>([]),
    [status, setStatus] = useState<Status | null>(null),
    [result, setResult] = useState<Result | null>(null),
    [indices, setIndices] = useState<number[]>([]);
  const [reading, setReading] = useState(false),
    [writing, setWriting] = useState(false),
    [pending, setPending] = useState<Command | null>(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [storageWarning, setStorageWarning] = useState(""),
    [invalidMarker, setInvalidMarker] = useState<string | null>(null);
  const storageKey = `planning.angle-command.v1:${scope}`;
  const { active: memory, retired } = useMemo(
    () => recoveryFor(workspace.clear),
    [workspace.clear],
  );
  const readMarker = useCallback(() => {
    const fallback = memory.get(storageKey) ?? null;
    try {
      let stored = sessionStorage.getItem(storageKey);
      // A lost storage write can leave an older, already settled marker
      // alongside a newer memory-only retry. Delete only that exact marker.
      if (stored !== null && stored === retired.get(storageKey)) {
        sessionStorage.removeItem(storageKey);
        stored = null;
      }
      retired.delete(storageKey);
      return { raw: stored ?? fallback, available: true };
    } catch {
      setStorageWarning(unavailable);
      return { raw: fallback, available: false };
    }
  }, [memory, retired, storageKey]);
  const current = () => {
    const now = workspace.current?.() ?? workspace;
    return (
      alive.current &&
      now.status === "ready" &&
      now.actor?.id === actorId &&
      now.selectedWorkspace?.id === workspaceId &&
      now.generation === generation &&
      now.selectedWorkspace?.role === role &&
      authRef.current.isLoaded &&
      authRef.current.isSignedIn &&
      authRef.current.sessionId === sessionId
    );
  };
  const currentRef = useRef(current);
  currentRef.current = current;
  const checkedStatus = (value: unknown, id?: string) =>
    verifiedStatus(value, props.audienceId, id);
  const storeStatus = (value: Status) => {
    const previous = statusRef.current;
    if (previous?.id === value.id && previous.version > value.version) return;
    statusRef.current = value;
    setStatus(value);
    if (
      previous?.id !== value.id ||
      previous?.resultId !== value.resultId ||
      value.state !== "succeeded"
    ) {
      resultRef.current = null;
      setResult(null);
      setIndices([]);
    }
    setHistory((previous) =>
      [value, ...previous.filter((row) => row.id !== value.id)].slice(0, 10),
    );
  };
  const storeStatusRef = useRef(storeStatus);
  storeStatusRef.current = storeStatus;
  const retire = (command: Command) => {
    if (pendingRef.current !== command) return;
    if (memory.get(storageKey) === command.raw) memory.delete(storageKey);
    if (!retired.has(storageKey)) retired.set(storageKey, command.raw);
    const { raw } = readMarker();
    if (raw !== null && raw !== command.raw) {
      setInvalidMarker(raw);
      setStorageWarning(
        "Recovery data changed. Review it before another write.",
      );
    }
    pendingRef.current = null;
    setPending(null);
    if (conflictRef.current === command) conflictRef.current = null;
    setRetirable((previous) => (previous === command ? null : previous));
  };
  const loadHistory = useCallback(async () => {
    if (!currentRef.current() || readFlight.current || writeFlight.current)
      return;
    const token = {};
    readFlight.current = token;
    setReading(true);
    setHistoryReady(false);
    setError("");
    try {
      const value = await readHistoryRef.current<{ items: unknown[] }>(
        `/api/planning/angle-suggestions?audienceId=${encodeURIComponent(propsRef.current.audienceId)}`,
      );
      if (!currentRef.current() || readFlight.current !== token) return;
      if (!value || !Array.isArray(value.items) || value.items.length > 10)
        throw Error();
      const rows = value.items.map((row) =>
        verifiedStatus(row, propsRef.current.audienceId),
      );
      if (new Set(rows.map((row) => row.id)).size !== rows.length)
        throw Error();
      setHistory(rows);
      const selected = statusRef.current;
      const refreshed = rows.find((row) => row.id === selected?.id);
      if (refreshed && (!selected || refreshed.version >= selected.version))
        storeStatusRef.current(refreshed);
      setHistoryReady(true);
      setLastReadAt(Date.now());
    } catch {
      if (currentRef.current() && readFlight.current === token)
        setError("Angle request history could not be loaded. Refresh history.");
    } finally {
      if (readFlight.current === token) {
        readFlight.current = null;
        if (currentRef.current()) setReading(false);
      }
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    const { raw } = readMarker();
    if (raw !== null) {
      try {
        const value = markerSchema.parse(JSON.parse(raw));
        if (value.scope !== scope || value.startedAt > Date.now() + 300000)
          throw Error();
        memory.set(storageKey, raw);
        const command = { ...value, raw, reviewed: false };
        pendingRef.current = command;
        setPending(command);
      } catch {
        setInvalidMarker(raw);
        setStorageWarning(
          "Saved command recovery could not be verified. Review before another write.",
        );
      }
    }
    void loadHistory();
    return () => {
      alive.current = false;
      readFlight.current = null;
    };
  }, [loadHistory, memory, readMarker, scope, storageKey]);
  async function readStatus(id: string) {
    if (!current() || readFlight.current || writeFlight.current) return;
    const token = {};
    readFlight.current = token;
    setReading(true);
    setError("");
    try {
      const next = checkedStatus(
        await requestRef.current(
          `/api/planning/requests/${encodeURIComponent(id)}`,
        ),
        id,
      );
      if (!current() || readFlight.current !== token) return;
      storeStatus(next);
      const command = pendingRef.current;
      if (
        command?.reviewed &&
        command.kind === "cancel" &&
        command.targetId === next.id
      )
        setRetirable(cancellationAvailable(next) ? null : command);
      setLastReadAt(Date.now());
    } catch {
      if (current() && readFlight.current === token)
        setError("Angle status could not be verified. Refresh status.");
    } finally {
      if (readFlight.current === token) {
        readFlight.current = null;
        if (current()) setReading(false);
      }
    }
  }
  async function readResult(
    source: Status,
    command?: Command,
    expectedIds?: string[],
  ) {
    if (!source.resultId || source.state !== "succeeded")
      throw Error("Verified suggestions are unavailable.");
    const value = resultSchema.parse(
      await requestRef.current(
        `/api/planning/suggestion-results/${encodeURIComponent(source.resultId)}`,
      ),
    );
    if (
      value.id !== source.resultId ||
      value.requestId !== source.id ||
      value.audienceId !== props.audienceId
    )
      throw Error("Suggestions did not match this request.");
    if (!current()) return;
    const activeCommand = command ?? pendingRef.current;
    if (
      activeCommand?.kind === "accept" &&
      activeCommand.reviewed &&
      activeCommand.targetId === value.id &&
      activeCommand.requestId === value.requestId &&
      activeCommand.scope === scope
    ) {
      const rows = activeCommand.indices.map(
        (index) =>
          value.suggestions.find((row) => row.index === index)?.acceptedAngle,
      );
      if (
        rows.every((row) => !!row) &&
        (!expectedIds ||
          rows.every((row, index) => row?.id === expectedIds[index]))
      ) {
        retire(activeCommand);
        if (!propsRef.current.disabled)
          propsRef.current.onAccepted(
            rows.filter((row): row is SuggestedPlanningAngle => !!row),
          );
        setNotice(
          "Accepted angles were verified. Choose active angles from the angle list; edit them there after acceptance.",
        );
      } else if (command)
        throw Error(
          "Acceptance readback is incomplete. Check suggestions before another write.",
        );
    }
    const previous = resultRef.current;
    const sameOriginal =
      previous?.id === value.id &&
      previous.requestId === value.requestId &&
      previous.audienceId === value.audienceId &&
      previous.adapterId === value.adapterId &&
      previous.modelId === value.modelId &&
      previous.suggestions.every((row) => {
        const next = value.suggestions.find((item) => item.index === row.index);
        return next?.name === row.name && next.description === row.description;
      });
    resultRef.current = value;
    setResult(value);
    setIndices((selected) =>
      sameOriginal
        ? selected.filter((index) =>
            value.suggestions.some(
              (row) => row.index === index && !row.acceptedAngle,
            ),
          )
        : [],
    );
    setLastReadAt(Date.now());
    if (
      activeCommand &&
      pendingRef.current === activeCommand &&
      conflictRef.current === activeCommand &&
      activeCommand.kind === "accept" &&
      activeCommand.reviewed &&
      activeCommand.targetId === value.id &&
      activeCommand.requestId === value.requestId &&
      activeCommand.scope === scope
    )
      setRetirable(activeCommand);
    return value;
  }
  async function openResult(offerAccepted = false) {
    if (!status || !current() || readFlight.current || writeFlight.current)
      return;
    const token = {};
    readFlight.current = token;
    setReading(true);
    setError("");
    setResult(null);
    try {
      const fresh = await readResult(status);
      if (fresh && current() && offerAccepted && !propsRef.current.disabled)
        propsRef.current.onAccepted(
          fresh.suggestions.flatMap((row) =>
            row.acceptedAngle ? [row.acceptedAngle] : [],
          ),
        );
    } catch {
      if (current()) {
        resultRef.current = null;
        setResult(null);
        setIndices([]);
        setError("Suggestions could not be verified. Read suggestions again.");
      }
    } finally {
      if (readFlight.current === token) {
        readFlight.current = null;
        if (current()) setReading(false);
      }
    }
  }
  function begin(
    kind: Command["kind"],
    targetId: string | null = null,
    selected: number[] = [],
  ) {
    if (
      !current() ||
      propsRef.current.disabled ||
      readFlight.current ||
      writeFlight.current ||
      pendingRef.current ||
      invalidMarker !== null
    )
      return;
    const marker = markerSchema.parse({
      protocol: "planning.angle-command.v1",
      scope,
      key: crypto.randomUUID(),
      startedAt: Date.now(),
      kind,
      targetId,
      requestId: kind === "accept" ? (result?.requestId ?? null) : null,
      indices: selected,
    });
    const raw = JSON.stringify(marker),
      command = { ...marker, raw, reviewed: true };
    const { raw: old, available } = readMarker();
    if (old !== null) {
      setInvalidMarker(old);
      setStorageWarning(
        "Recovery data changed. Review it before another write.",
      );
      return;
    }
    if (available)
      try {
        sessionStorage.setItem(storageKey, raw);
        if (sessionStorage.getItem(storageKey) !== raw) {
          setInvalidMarker(sessionStorage.getItem(storageKey) ?? "");
          return;
        }
      } catch {
        setStorageWarning(unavailable);
      }
    memory.set(storageKey, raw);
    pendingRef.current = command;
    conflictRef.current = null;
    setRetirable(null);
    setPending(command);
    void execute(command);
  }
  async function execute(command: Command) {
    if (
      !current() ||
      propsRef.current.disabled ||
      readFlight.current ||
      writeFlight.current ||
      pendingRef.current !== command ||
      !command.reviewed
    )
      return;
    if (Date.now() - command.startedAt >= lifetime) {
      setError(
        "The 24-hour exact retry window ended. Read current history or suggestions before reviewing a separate intent.",
      );
      return;
    }
    const { raw } = readMarker();
    if (raw !== null && raw !== command.raw) {
      setInvalidMarker(raw);
      setError("Recovery data changed. Review it before retrying.");
      return;
    }
    writeFlight.current = command;
    setWriting(true);
    setError("");
    setNotice("");
    try {
      const path =
        command.kind === "request"
          ? "/api/planning/angle-suggestions"
          : command.kind === "accept"
            ? `/api/planning/suggestion-results/${command.targetId}/accept`
            : `/api/planning/requests/${command.targetId}/cancel`;
      const body =
        command.kind === "request"
          ? { audienceId: props.audienceId }
          : command.kind === "accept"
            ? { indices: command.indices }
            : {};
      const value = await requestRef.current<unknown>(path, {
        method: "POST",
        headers: { "Idempotency-Key": command.key },
        body: JSON.stringify(body),
      });
      if (!current() || pendingRef.current !== command) return;
      if (command.kind === "request") {
        const next = checkedStatus(value);
        storeStatus(next);
        retire(command);
      } else if (command.kind === "cancel") {
        const acknowledged = checkedStatus(value, String(command.targetId));
        if (acknowledged.state !== "cancelled") throw Error();
        const next = checkedStatus(
          await requestRef.current(
            `/api/planning/requests/${command.targetId}`,
          ),
          String(command.targetId),
        );
        if (!current()) return;
        if (next.state !== "cancelled" || next.version < acknowledged.version)
          throw Error();
        storeStatus(next);
        retire(command);
        setNotice("Cancellation was verified.");
      } else {
        const ack = z
          .object({ resultId: uuid, audienceId: uuid, angleIds: z.array(uuid) })
          .parse(value);
        if (
          ack.resultId !== command.targetId ||
          ack.audienceId !== props.audienceId ||
          ack.angleIds.length !== command.indices.length ||
          new Set(ack.angleIds).size !== ack.angleIds.length ||
          !command.requestId
        )
          throw Error();
        const source = checkedStatus(
          await requestRef.current(
            `/api/planning/requests/${command.requestId}`,
          ),
          command.requestId,
        );
        if (!current()) return;
        if (source.resultId !== command.targetId) throw Error();
        storeStatus(source);
        await readResult(source, command, ack.angleIds);
      }
    } catch (cause) {
      if (!current()) return;
      const statusCode =
        cause && typeof cause === "object" && "status" in cause
          ? Number(cause.status)
          : 0;
      if (statusCode === 409 && command.kind !== "request") {
        conflictRef.current = command;
        try {
          const requestId =
            command.kind === "cancel" ? command.targetId : command.requestId;
          if (!requestId) throw Error();
          const source = checkedStatus(
            await requestRef.current(`/api/planning/requests/${requestId}`),
            requestId,
          );
          if (!current()) return;
          storeStatus(source);
          if (command.kind === "cancel") {
            if (!cancellationAvailable(source)) {
              setRetirable(command);
              setError(
                "Cancellation was not accepted. Review current status before retiring this saved cancellation.",
              );
              return;
            }
          } else if (source.resultId === command.targetId) {
            const verified = await readResult(source);
            if (!current()) return;
            if (pendingRef.current !== command) {
              setError("");
              return;
            }
            if (verified) {
              setRetirable(command);
              setError(
                "Acceptance was refused. Review the current verified result before retiring this saved acceptance.",
              );
              return;
            }
          }
        } catch {
          /* Unverified readback retains the exact original command. */
        }
      }
      if (current())
        setError(
          "The command outcome is uncertain. Check current reads or retry the exact command.",
        );
    } finally {
      if (writeFlight.current === command) {
        writeFlight.current = null;
        if (current()) setWriting(false);
      }
    }
  }
  async function checkSavedAcceptance() {
    const command = pendingRef.current;
    if (
      !command?.reviewed ||
      command.kind !== "accept" ||
      !command.requestId ||
      !current() ||
      readFlight.current ||
      writeFlight.current
    )
      return;
    const token = {};
    readFlight.current = token;
    setReading(true);
    setError("");
    try {
      const source = checkedStatus(
        await requestRef.current(`/api/planning/requests/${command.requestId}`),
        command.requestId,
      );
      if (!current() || source.resultId !== command.targetId) return;
      storeStatus(source);
      await readResult(source);
    } catch {
      if (current())
        setError(
          "Saved acceptance could not be verified. Check its request and suggestions again.",
        );
    } finally {
      if (readFlight.current === token) {
        readFlight.current = null;
        if (current()) setReading(false);
      }
    }
  }
  const unresolved = history.some(
    (row) =>
      row.state === "pending" ||
      row.state === "running" ||
      row.errorCode === "OUTCOME_UNKNOWN",
  );
  const locked =
    reading ||
    writing ||
    !!pending ||
    invalidMarker !== null ||
    !!props.disabled;
  return (
    <section className="surface section-space" aria-label="Angle suggestions">
      <h3>Suggested angles</h3>
      <p>
        Requests use saved workspace context. Campaign edits and angle
        selections stay unsaved. Generation requires separately configured
        execution and funding.
      </p>
      <button
        type="button"
        className="button"
        disabled={locked || unresolved || !historyReady}
        onClick={() => begin("request")}
      >
        Suggest 5 angles
      </button>{" "}
      <button
        type="button"
        className="button"
        disabled={reading || writing}
        onClick={() => void loadHistory()}
      >
        Refresh angle request history
      </button>
      {storageWarning && <p role="status">{storageWarning}</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {reading && <p role="status">Reading angle requests…</p>}
      {!reading && historyReady && !history.length && (
        <p>No saved angle requests for this audience.</p>
      )}
      {pending && (
        <section aria-label="Saved angle command">
          <p>
            {pending.kind} command for this audience.{" "}
            {pending.indices.length
              ? `Selected suggestions ${pending.indices.map((index) => index + 1).join(", ")}.`
              : ""}{" "}
            The earlier operation may still finish.
          </p>
          {Date.now() - pending.startedAt >= lifetime && (
            <>
              <p>
                The exact retry window ended. Read current history or
                suggestions before retiring this retry. An earlier operation may
                still exist.
              </p>
              <button
                className="button"
                type="button"
                disabled={
                  reading ||
                  writing ||
                  lastReadAt < pending.startedAt + lifetime
                }
                onClick={() => {
                  retire(pending);
                  setNotice(
                    "Expired retry retired after review. Any new request requires a separate deliberate action.",
                  );
                }}
              >
                Retire expired command after reviewing current reads
              </button>
            </>
          )}
          {pending.reviewed && retirable === pending && (
            <>
              <p>
                The saved intent has a current readback. Retiring it sends no
                write. Review any new selection before submitting a separate
                command.
              </p>
              <button
                className="button"
                type="button"
                disabled={reading || writing}
                onClick={() => {
                  retire(pending);
                  setError("");
                  setIndices([]);
                  setNotice(
                    "Saved intent retired after review. Any new command requires a deliberate selection.",
                  );
                }}
              >
                {pending.kind === "cancel"
                  ? "Retire saved cancellation after review"
                  : "Retire refused acceptance after review"}
              </button>
            </>
          )}
          {pending.reviewed && pending.kind === "accept" && (
            <button
              className="button"
              type="button"
              disabled={reading || writing}
              onClick={() => void checkSavedAcceptance()}
            >
              Check saved acceptance
            </button>
          )}
          {!pending.reviewed ? (
            <button
              className="button"
              type="button"
              onClick={() => {
                const command = { ...pending, reviewed: true };
                pendingRef.current = command;
                setPending(command);
              }}
            >
              Review saved command
            </button>
          ) : (
            <button
              className="button"
              type="button"
              disabled={
                reading || writing || !!props.disabled || retirable === pending
              }
              onClick={() => void execute(pending)}
            >
              Retry exact command
            </button>
          )}
        </section>
      )}
      {invalidMarker !== null && (
        <section>
          <p>
            Discarding unverified recovery data retires its retry. An earlier
            operation may still exist. Review request history first.
          </p>
          <button
            className="button"
            type="button"
            disabled={reading || writing}
            onClick={() => {
              try {
                if (sessionStorage.getItem(storageKey) !== invalidMarker)
                  throw Error();
                sessionStorage.removeItem(storageKey);
                if (memory.get(storageKey) === invalidMarker)
                  memory.delete(storageKey);
                setInvalidMarker(null);
              } catch {
                setError(
                  "Recovery data could not be cleared. Reload and review it again.",
                );
              }
            }}
          >
            Discard unverified recovery after review
          </button>
        </section>
      )}
      {history.map((row) => (
        <article key={row.id}>
          <p>{row.id === status?.id ? "Selected angle request" : label(row)}</p>
          <p>
            Created <time>{row.createdAt}</time>
          </p>
          <button
            className="button"
            type="button"
            disabled={reading || writing}
            onClick={() => void readStatus(row.id)}
          >
            Open angle request
          </button>
        </article>
      ))}
      {status && (
        <section aria-label="Current angle request">
          <p>{label(status)}</p>
          <button
            className="button"
            type="button"
            disabled={reading || writing}
            onClick={() => void readStatus(status.id)}
          >
            Refresh angle request status
          </button>
          {cancellationAvailable(status) && (
            <button
              className="button"
              type="button"
              disabled={locked}
              onClick={() => begin("cancel", status.id)}
            >
              Request angle cancellation
            </button>
          )}
          {status.state === "succeeded" && status.resultId && (
            <button
              className="button"
              type="button"
              disabled={reading || writing}
              onClick={() => void openResult()}
            >
              Read verified suggestions
            </button>
          )}
        </section>
      )}
      {result && (
        <section aria-label="Verified angle suggestions">
          <p>
            {result.adapterId} · {result.modelId}
          </p>
          <p>
            Accept selected suggestions, then use the existing angle editor to
            revise them.
          </p>
          {result.suggestions.map((row) => (
            <article key={row.index}>
              <h4>{row.name}</h4>
              <p>{row.description}</p>
              {row.acceptedAngle ? (
                <p>
                  Previously accepted ·{" "}
                  {row.acceptedAngle.active ? "Active" : "Archived"} · Version{" "}
                  {row.acceptedAngle.version} ·{" "}
                  {row.acceptedAngle.provenance === "provider"
                    ? "Provider"
                    : "Manual"}{" "}
                  provenance. Current name {row.acceptedAngle.name}
                </p>
              ) : (
                <label>
                  <input
                    type="checkbox"
                    aria-label={`Accept suggestion ${row.index + 1}`}
                    disabled={locked}
                    checked={indices.includes(row.index)}
                    onChange={(event) =>
                      setIndices((previous) =>
                        event.target.checked
                          ? [...previous, row.index]
                          : previous.filter((index) => index !== row.index),
                      )
                    }
                  />
                  Accept this suggestion
                </label>
              )}
            </article>
          ))}
          <button
            className="button"
            type="button"
            disabled={locked || !indices.length}
            onClick={() => begin("accept", result.id, indices)}
          >
            Accept selected angles
          </button>
          {result.suggestions.some((row) => row.acceptedAngle) && (
            <button
              className="button"
              type="button"
              disabled={reading || writing || !!props.disabled || !!pending}
              onClick={() => void openResult(true)}
            >
              Refresh accepted angles in the angle list
            </button>
          )}
        </section>
      )}
    </section>
  );
}
