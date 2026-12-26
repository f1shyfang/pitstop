"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/fastlane/ui";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { ApiError, useWorkspaceApi } from "@/lib/client/api-fetch";
import { useManualExpiry } from "./manual-expiry";
import {
  assertManualText,
  encodeManualCommand,
  hasObservationDetails,
  type ObservationDraft,
  ObservationFields,
  observationDraft,
  observationInput,
  utcObservationTime,
} from "./manual-observation-fields";

type Evidence = {
  id: string;
  kind: string;
  origin: string;
  sourceClass: string | null;
  excerpt: string;
  expired?: boolean;
  reference_url: string | null;
  observed_at: string | null;
  captured_at: string;
  current_revision: number;
  version: number;
  provider: string | null;
  provider_version: string | null;
  windowStart?: string | null;
  windowEnd?: string | null;
  limitations?: string | null;
};
type HistoryPage = { items: Evidence[]; nextCursor: string | null };
function historyPage(
  value: HistoryPage,
  kind: "manual_customer" | "trend_source",
): HistoryPage {
  if (
    !value ||
    !Array.isArray(value.items) ||
    value.items.length > 100 ||
    (value.nextCursor !== null &&
      (typeof value.nextCursor !== "string" ||
        !value.nextCursor ||
        value.nextCursor.length > 1024)) ||
    value.items.some(
      (item) =>
        !item ||
        !manual(item) ||
        item.kind !== kind ||
        typeof item.id !== "string" ||
        !item.id ||
        !Number.isSafeInteger(item.version) ||
        item.version < 1,
    ) ||
    new Set(value.items.map((item) => item.id)).size !== value.items.length
  )
    throw Error("Manual history could not be verified. Refresh evidence.");
  return value;
}
type Editor = ObservationDraft & {
  kind: "manual_customer" | "trend_source";
  sourceClass: string | null;
  explicitClass: boolean;
  detailsEnabled: boolean;
  selection?: object;
  changedSinceSelection?: boolean;
  mode: "create" | "correct" | "redact";
  evidence: Evidence | null;
  excerpt: string;
  referenceUrl: string;
  observedAt: string;
  originalObservedAt?: string;
};
type Command = {
  path: string;
  method: string;
  body: string;
  key: string;
  requiresTrendSupport?: boolean;
};
const path = "/api/intelligence/workspaces/:workspaceId/evidence";
const manual = (item: Evidence) =>
  ["manual_customer", "trend_source"].includes(item.kind) &&
  item.origin === "manual";
const correctable = (item: Evidence) =>
  !item.expired &&
  manual(item) &&
  (item.kind === "trend_source"
    ? item.sourceClass === "manual_observation"
    : ["manual_observation", "manual_review"].includes(
        item.sourceClass ?? "",
      )) &&
  item.provider === null &&
  item.provider_version === null;
function withoutEvidenceContent(row: Evidence): Evidence {
  return {
    id: row.id,
    version: row.version,
    current_revision: row.current_revision,
    captured_at: row.captured_at,
    kind: row.kind,
    origin: row.origin,
    sourceClass: row.sourceClass,
    expired: true,
    excerpt: "",
    reference_url: null,
    observed_at: null,
    provider: null,
    provider_version: null,
  };
}
function referenceLink(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}
function message(error: unknown) {
  return error instanceof Error
    ? error.message
    : "Evidence is unavailable. Try again.";
}

/** Private state belongs to exactly one actor/workspace generation. */
export function ManualEvidenceClient({
  onChanged,
  onPendingChange,
  invalidation = 0,
}: {
  invalidation?: number;
  onChanged?: (redactedEvidenceId?: string) => void;
  onPendingChange?: (pending: boolean) => void;
}) {
  const workspace = useWorkspace();
  if (
    workspace.status !== "ready" ||
    !workspace.actor ||
    !workspace.selectedWorkspace
  )
    return null;
  const scope = [
    workspace.actor.id,
    workspace.selectedWorkspace.id,
    workspace.generation,
    workspace.selectedWorkspace.role,
  ].join("\u0000");
  return (
    <ManualEvidence
      key={scope}
      invalidation={invalidation}
      onChanged={onChanged}
      onPendingChange={onPendingChange}
    />
  );
}

function ManualEvidence({
  onChanged,
  onPendingChange,
  invalidation = 0,
}: {
  invalidation?: number;
  onChanged?: (redactedEvidenceId?: string) => void;
  onPendingChange?: (pending: boolean) => void;
}) {
  const workspace = useWorkspace();
  const { request } = useWorkspaceApi();
  const requestRef = useRef(request);
  requestRef.current = request;
  const actorId = workspace.actor?.id;
  const workspaceId = workspace.selectedWorkspace?.id;
  const generation = workspace.generation;
  const canManage = workspace.selectedWorkspace?.role === "owner";
  const alive = useRef(true);
  const sequence = useRef(0);
  const busyRef = useRef(false);
  const selection = useRef<object | null>(null);
  const selectedReadId = useRef<string | null>(null);
  const privacyRef = useRef(false);
  const trendsRef = useRef(false);
  const [trendsSupported, setTrendsSupported] = useState(false);
  const [historyKind, setHistoryKind] = useState<
    "manual_customer" | "trend_source"
  >("manual_customer");
  const historyKindRef = useRef(historyKind);
  historyKindRef.current = historyKind;
  const [privacyReady, setPrivacyReady] = useState(false);
  const [items, setItems] = useState<Evidence[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState("");
  const historyFlight = useRef<object | null>(null);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [pending, setPending] = useState<Command | null>(null);
  const [conflicted, setConflicted] = useState(false);
  const [closeReview, setCloseReview] = useState(false);
  const isCurrent = (owner = false) => {
    const current = workspace.current();
    return (
      alive.current &&
      current.status === "ready" &&
      current.actor?.id === actorId &&
      current.selectedWorkspace?.id === workspaceId &&
      current.generation === generation &&
      (!owner || current.selectedWorkspace?.role === "owner")
    );
  };
  const currentRef = useRef(isCurrent);
  currentRef.current = isCurrent;
  // Expiry cannot be reversed by editing. Keep only the content-free
  // management row so an overlapping read cannot restore earlier text.
  const expiry = useManualExpiry();
  const expiredIds = useRef(new Set<string>());
  useLayoutEffect(
    () =>
      expiry?.subscribe("evidence", (ids, reason) => {
        if (!currentRef.current()) return;
        setItems((rows) =>
          reason === "removed"
            ? rows.filter((item) => !ids.has(item.id))
            : rows.map((item) =>
                ids.has(item.id) ? withoutEvidenceContent(item) : item,
              ),
        );
        if (
          reason === "removed" &&
          selectedReadId.current &&
          ids.has(selectedReadId.current)
        ) {
          selection.current = null;
          selectedReadId.current = null;
          busyRef.current = false;
          setBusy(false);
        }
        setEditor((value) =>
          value?.evidence &&
          (reason === "removed" || !value.evidence.expired) &&
          ids.has(value.evidence.id)
            ? null
            : value,
        );
      }),
    [expiry],
  );
  const acceptEvidence = useCallback(
    (row: Evidence) => {
      if (row.expired) {
        expiredIds.current.add(row.id);
        if (!expiry?.has(row.id)) expiry?.report("evidence", [row.id]);
      }
      return expiredIds.current.has(row.id) || expiry?.has(row.id)
        ? withoutEvidenceContent(row)
        : row;
    },
    [expiry],
  );
  const acceptPage = useCallback(
    (rows: Evidence[]) => {
      // Report a page as a single change. An older insight list cannot prove
      // which of these sources it used.
      expiry?.report(
        "evidence",
        rows.filter((row) => row.expired).map((row) => row.id),
      );
      const currentRows = rows
        .filter((row) => !expiry?.isRemoved(row.id))
        .map(acceptEvidence);
      setEditor((current) =>
        current?.evidence &&
        currentRows.some(
          (item) => item.id === current.evidence?.id && item.expired,
        )
          ? null
          : current,
      );
      return currentRows;
    },
    [acceptEvidence, expiry],
  );
  const reload = useCallback(async () => {
    const attempt = ++sequence.current;
    const flight = {};
    historyFlight.current = flight;
    setNextCursor(null);
    setLoadingOlder(false);
    setOlderError("");
    setItems([]);
    setLoading(true);
    setReadError("");
    privacyRef.current = false;
    setPrivacyReady(false);
    try {
      // Capability absence or failure never activates private authoring. Reads
      // and removal remain independent of readiness for new customer content.
      const [evidence, capabilities] = await Promise.allSettled([
        requestRef
          .current<HistoryPage>(
            `${path}?view=${historyKind === "trend_source" ? "manual-trends" : "manual"}&limit=25`,
          )
          .then((value) => {
            const page = historyPage(value, historyKind);
            // A capability read must not delay withdrawal of a proved-expired
            // correction or its citations in the other panel.
            if (currentRef.current() && sequence.current === attempt)
              acceptPage(page.items);
            return page;
          }),
        requestRef.current<{
          research?: { privacy?: boolean; manualTrends?: boolean };
        }>("/api/intelligence/workspaces/:workspaceId/capabilities"),
      ]);
      if (!currentRef.current() || sequence.current !== attempt) return;
      const ready =
        capabilities.status === "fulfilled" &&
        capabilities.value.research?.privacy === true;
      privacyRef.current = ready;
      setPrivacyReady(ready);
      const supported =
        capabilities.status === "fulfilled" &&
        capabilities.value.research?.manualTrends === true;
      trendsRef.current = supported;
      setTrendsSupported(supported);
      if (historyKind === "trend_source" && !supported) {
        setReadError(
          "Manual trends are unavailable on this server. Refresh to recheck support.",
        );
        return;
      }
      if (evidence.status === "fulfilled") {
        // A sibling may also have learnt about expiry while capabilities
        // were in flight. Apply the latest set before rendering.
        setItems(evidence.value.items.map(acceptEvidence));
        setNextCursor(evidence.value.nextCursor);
      } else {
        setItems([]);
        setReadError(message(evidence.reason));
      }
    } finally {
      if (historyFlight.current === flight) historyFlight.current = null;
      if (currentRef.current() && sequence.current === attempt)
        setLoading(false);
    }
  }, [historyKind, acceptPage, acceptEvidence]);
  async function loadOlder() {
    if (
      !isCurrent() ||
      historyFlight.current ||
      loading ||
      busyRef.current ||
      !nextCursor
    )
      return;
    const attempt = sequence.current;
    const cursor = nextCursor;
    const flight = {};
    historyFlight.current = flight;
    setLoadingOlder(true);
    setOlderError("");
    try {
      const page = historyPage(
        await requestRef.current<HistoryPage>(
          `${path}?view=${historyKind === "trend_source" ? "manual-trends" : "manual"}&limit=25&cursor=${encodeURIComponent(cursor)}`,
        ),
        historyKind,
      );
      if (
        !isCurrent() ||
        attempt !== sequence.current ||
        historyFlight.current !== flight
      )
        return;
      if (page.nextCursor === cursor)
        throw Error(
          "Manual history changed. Refresh evidence before loading more.",
        );
      const currentRows = acceptPage(page.items);
      setItems((previous) => {
        const known = new Set(previous.map((item) => item.id));
        const due = new Map(
          currentRows
            .filter((item) => item.expired)
            .map((item) => [item.id, item]),
        );
        return [
          ...previous.map((item) => due.get(item.id) ?? item),
          ...currentRows.filter((item) => !known.has(item.id)),
        ];
      });
      setNextCursor(page.nextCursor);
    } catch (cause) {
      if (
        isCurrent() &&
        attempt === sequence.current &&
        historyFlight.current === flight
      )
        setOlderError(
          cause instanceof ApiError &&
            [400, 409, 410, 422].includes(cause.status)
            ? "History continuation changed. Refresh evidence to start again."
            : message(cause),
        );
    } finally {
      if (historyFlight.current === flight) {
        historyFlight.current = null;
        if (isCurrent() && attempt === sequence.current) setLoadingOlder(false);
      }
    }
  }
  useEffect(() => {
    alive.current = true;
    void reload();
    return () => {
      alive.current = false;
      sequence.current++;
    };
  }, [reload]);

  const lastInvalidation = useRef(invalidation);
  useLayoutEffect(() => {
    if (lastInvalidation.current === invalidation) return;
    lastInvalidation.current = invalidation;
    // Retire only a superseded detail read. An uncertain write owns its own key.
    if (selectedReadId.current !== null) {
      selectedReadId.current = null;
      busyRef.current = false;
      setBusy(false);
    }
    selection.current = null;
    setItems([]);
    setEditor((value) => (value?.mode === "create" ? value : null));
    setConflicted(false);
    setError("");
    setNotice("A cited source was removed. Refreshing evidence.");
    void reload();
  }, [invalidation, reload]);

  async function open(item: Evidence, mode: "correct" | "redact") {
    if (
      !isCurrent(true) ||
      item.kind !== historyKindRef.current ||
      busyRef.current ||
      pending ||
      (mode === "correct" &&
        (!privacyRef.current ||
          (item.kind === "trend_source" && !trendsRef.current)))
    )
      return;
    const selected = {};
    selection.current = selected;
    selectedReadId.current = item.id;
    busyRef.current = true;
    setBusy(true);
    setEditor(null);
    setCloseReview(false);
    setError("");
    setNotice("");
    try {
      const loaded = await requestRef.current<Evidence>(
        `${path}/${encodeURIComponent(item.id)}`,
      );
      if (
        lastInvalidation.current !== invalidation ||
        selection.current !== selected ||
        expiry?.isRemoved(item.id) ||
        !isCurrent(true) ||
        (mode === "correct" && !privacyRef.current)
      )
        return;
      if (loaded.id !== item.id || !manual(loaded) || loaded.kind !== item.kind)
        throw new Error(
          "This evidence could not be verified. Refresh the list.",
        );
      const current = acceptEvidence(loaded);
      if (current.expired) {
        setItems((rows) =>
          rows.map((row) => (row.id === current.id ? current : row)),
        );
        if (mode === "correct") {
          setError("This source is no longer available for correction.");
          return;
        }
      }
      if (
        current.sourceClass !== item.sourceClass ||
        typeof current.excerpt !== "string" ||
        !Number.isSafeInteger(current.version) ||
        current.version < 1 ||
        !Number.isSafeInteger(current.current_revision) ||
        current.current_revision < 1 ||
        (mode === "correct" && !correctable(current))
      )
        throw new Error(
          "This evidence could not be verified. Refresh the list.",
        );
      setConflicted(false);
      setEditor({
        selection: selected,
        changedSinceSelection:
          current.version !== item.version ||
          current.current_revision !== item.current_revision ||
          current.excerpt !== item.excerpt ||
          current.reference_url !== item.reference_url ||
          current.captured_at !== item.captured_at ||
          current.observed_at !== item.observed_at,
        mode,
        kind: current.kind as "manual_customer" | "trend_source",
        sourceClass: current.sourceClass,
        explicitClass: false,
        detailsEnabled:
          current.kind === "trend_source" ||
          hasObservationDetails(observationDraft(current)),
        ...observationDraft(current),
        evidence: current,
        excerpt: current.excerpt,
        referenceUrl: current.reference_url ?? "",
        observedAt: current.observed_at
          ? new Date(current.observed_at).toISOString()
          : "",
        originalObservedAt: current.observed_at
          ? new Date(current.observed_at).toISOString()
          : "",
      });
    } catch (cause) {
      if (
        selection.current === selected &&
        lastInvalidation.current === invalidation &&
        isCurrent()
      )
        setError(message(cause));
    } finally {
      if (selection.current === selected && isCurrent()) {
        selectedReadId.current = null;
        busyRef.current = false;
        setBusy(false);
      }
    }
  }
  async function execute(command: Command) {
    if (
      !isCurrent(true) ||
      busyRef.current ||
      (command.method !== "DELETE" &&
        (!privacyRef.current ||
          (command.requiresTrendSupport && !trendsRef.current)))
    )
      return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    setPending(command);
    // Invalidate dependent local views before an outcome can become uncertain.
    onPendingChange?.(true);
    try {
      const result = await requestRef.current<{
        expired?: boolean;
        localComplete?: boolean;
        pendingDestinations?: string[];
      }>(command.path, {
        method: command.method,
        body: command.body,
        headers: { "Idempotency-Key": command.key },
      });
      if (!isCurrent(true)) return;
      setPending(null);
      setEditor(null);
      setCloseReview(false);
      if (command.method === "DELETE") {
        if (result.localComplete === true) {
          const deletedId = command.path.split("/").at(-1);
          setItems((current) =>
            current.filter((item) => item.id !== deletedId),
          );
        }
        setNotice(
          result.localComplete === true
            ? result.pendingDestinations?.length
              ? "Removed locally. Downstream updates are pending."
              : "Removed locally. No downstream updates are pending."
            : "Redaction was received. Refresh to check the current evidence.",
        );
      } else
        setNotice(
          result.expired === true
            ? "Earlier evidence command recorded. Content retention has expired."
            : "Evidence saved.",
        );
      onChanged?.(
        command.method === "DELETE" && result.localComplete === true
          ? command.path.split("/").at(-1)
          : undefined,
      );
      onPendingChange?.(false);
      await reload();
    } catch (cause) {
      if (!isCurrent()) return;
      setError(message(cause));
      if (
        cause instanceof ApiError &&
        cause.status >= 400 &&
        cause.status < 500
      ) {
        setPending(null);
        if (
          cause.status === 409 &&
          cause.code === "CONFLICT" &&
          cause.fields?.content === "expired"
        ) {
          const expiredId =
            command.method === "PATCH"
              ? command.path.split("/").at(-1)
              : undefined;
          if (expiredId) {
            expiredIds.current.add(expiredId);
            expiry?.report("evidence", [expiredId]);
          }
          // A current refusal is authoritative even when an earlier list GET
          // remains in flight. Preserve no visible source text from that read.
          sequence.current++;
          historyFlight.current = null;
          selection.current = null;
          setLoading(false);
          setLoadingOlder(false);
          setItems([]);
          setNextCursor(null);
          setEditor(null);
          setCloseReview(false);
          setConflicted(false);
          setError("");
          setNotice(
            "Evidence retention expired. Refresh evidence for content-free removal.",
          );
          onChanged?.();
          onPendingChange?.(false);
          return;
        }
        if (cause.fields?.receipt === "redacted") {
          setItems([]);
          setEditor(null);
          setConflicted(false);
          setError("");
          setNotice(
            "Evidence was redacted. The saved request is no longer available.",
          );
          onChanged?.(
            command.method === "POST"
              ? undefined
              : command.path.split("/").at(-1),
          );
          onPendingChange?.(false);
          await reload();
          return;
        }
        onChanged?.();
        onPendingChange?.(false);
        if (cause.status === 409) setConflicted(true);
      }
    } finally {
      if (isCurrent()) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }
  function save() {
    if (!editor || !isCurrent(true) || busyRef.current || conflicted || pending)
      return;
    if (
      editor.mode === "redact" &&
      (!editor.selection || selection.current !== editor.selection)
    )
      return;
    if (editor.mode !== "redact" && !privacyRef.current) return;
    try {
      let body: unknown;
      if (editor.mode === "redact")
        body = { expectedVersion: editor.evidence?.version };
      else {
        assertManualText([
          editor.excerpt,
          editor.referenceUrl,
          editor.observedAt,
        ]);
        if (
          (editor.kind === "trend_source" ||
            editor.explicitClass ||
            editor.detailsEnabled) &&
          !trendsRef.current
        )
          throw Error(
            "Manual trend and review support must be rechecked before saving.",
          );
        let observedAt: string | null = null;
        if (editor.observedAt.trim()) {
          if (editor.kind === "trend_source")
            observedAt = utcObservationTime(editor.observedAt);
          else {
            const date = new Date(editor.observedAt);
            if (!Number.isFinite(date.getTime()))
              throw Error("Enter a valid observation date and time.");
            observedAt = utcObservationTime(date.toISOString());
          }
        }
        const metadata =
          editor.kind === "trend_source" ||
          editor.detailsEnabled ||
          hasObservationDetails(editor)
            ? observationInput(editor, editor.kind === "trend_source")
            : {};
        body = {
          excerpt: editor.excerpt.trim(),
          referenceUrl: editor.referenceUrl.trim() || null,
          observedAt,
          ...metadata,
          ...(editor.evidence
            ? { expectedVersion: editor.evidence.version }
            : editor.explicitClass
              ? { kind: editor.kind, sourceClass: editor.sourceClass }
              : {}),
        };
      }
      const encoded = encodeManualCommand(body);
      void execute({
        path: editor.evidence
          ? `${path}/${encodeURIComponent(editor.evidence.id)}`
          : path,
        method:
          editor.mode === "create"
            ? "POST"
            : editor.mode === "correct"
              ? "PATCH"
              : "DELETE",
        body: encoded,
        key: crypto.randomUUID(),
        requiresTrendSupport:
          editor.mode !== "redact" &&
          (editor.kind === "trend_source" ||
            editor.explicitClass ||
            editor.detailsEnabled),
      });
    } catch (cause) {
      setError(message(cause));
    }
  }
  const switchHistory = (kind: "manual_customer" | "trend_source") => {
    if (kind === historyKindRef.current) return;
    if (
      editor ||
      pending ||
      busyRef.current ||
      loading ||
      !isCurrent() ||
      (kind === "trend_source" && !trendsRef.current)
    )
      return;
    sequence.current++;
    historyKindRef.current = kind;
    privacyRef.current = false;
    setPrivacyReady(false);
    selection.current = null;
    historyFlight.current = null;
    setItems([]);
    setNextCursor(null);
    setError("");
    setNotice("");
    setHistoryKind(kind);
  };
  return (
    <section className="surface section-space" aria-label="Manual evidence">
      <div className="split-heading">
        <h2>
          {historyKind === "trend_source" ? "Manual trends" : "Manual evidence"}
        </h2>
        <div className="inline">
          <Button
            disabled={loading || busy}
            onClick={() => {
              // Retire an unsubmitted selection; pending commands keep their
              // original path, body and key independently of visible detail.
              selection.current = null;
              setEditor((current) =>
                current?.mode === "redact" ? null : current,
              );
              if (!pending) onChanged?.();
              void reload();
            }}
          >
            Refresh evidence
          </Button>
          {(trendsSupported || historyKind === "trend_source") && (
            <>
              <Button
                disabled={!!editor || !!pending || busy || loading}
                onClick={() => switchHistory("manual_customer")}
              >
                Customer evidence
              </Button>
              <Button
                disabled={!!editor || !!pending || busy || loading}
                onClick={() => switchHistory("trend_source")}
              >
                Manual trends
              </Button>
            </>
          )}
          {canManage &&
            privacyReady &&
            (historyKind !== "trend_source" || trendsSupported) && (
              <Button
                disabled={busy || !!pending || !!editor || loading}
                onClick={() => {
                  if (
                    editor ||
                    pending ||
                    busyRef.current ||
                    loading ||
                    !isCurrent(true) ||
                    !privacyRef.current
                  )
                    return;
                  selection.current = null;
                  setError("");
                  setNotice("");
                  setConflicted(false);
                  setEditor({
                    mode: "create",
                    kind: historyKind,
                    sourceClass: "manual_observation",
                    explicitClass: trendsRef.current,
                    detailsEnabled: historyKind === "trend_source",
                    ...observationDraft(),
                    evidence: null,
                    excerpt: "",
                    referenceUrl: "",
                    observedAt: "",
                  });
                }}
              >
                {historyKind === "trend_source"
                  ? "Add manual trend"
                  : "Add manual evidence"}
              </Button>
            )}
        </div>
      </div>
      <p className="muted">
        Manual evidence history in this workspace. Entries are unverified and
        are not shared publicly.
      </p>
      {!privacyReady && (
        <p className="muted">
          Private evidence authoring is currently unavailable. Existing evidence
          can still be read or redacted by its workspace owner.
        </p>
      )}
      {loading && <p role="status">Loading evidence…</p>}
      {readError && <p role="alert">{readError}</p>}
      {olderError && <p role="alert">{olderError}</p>}
      {nextCursor && (
        <Button
          disabled={loading || loadingOlder || busy}
          onClick={() => void loadOlder()}
        >
          {loadingOlder
            ? "Loading older evidence…"
            : olderError
              ? "Retry older evidence"
              : "Load older evidence"}
        </Button>
      )}
      {!loading && !readError && items.length === 0 && (
        <p>No recent manual evidence.</p>
      )}
      {items.map((item) => {
        const href = referenceLink(item.reference_url);
        return (
          <article className="surface section-space" key={item.id}>
            {item.expired ? (
              <p>
                Evidence retention expired. Content is unavailable. Removal
                remains available.
              </p>
            ) : (
              <p style={{ whiteSpace: "pre-wrap" }}>{item.excerpt}</p>
            )}
            <p className="muted">
              {item.kind === "trend_source"
                ? "Unverified manual trend observation"
                : item.sourceClass === "manual_review"
                  ? "Unverified manual review"
                  : "Unverified manual evidence"}{" "}
              · Revision {item.current_revision}
            </p>
            {item.windowStart && (
              <p>
                Window: {item.windowStart} — {item.windowEnd}
              </p>
            )}
            {item.limitations && <p>{item.limitations}</p>}
            {item.observed_at && (
              <p>
                Observed: <time>{item.observed_at}</time>
              </p>
            )}
            <p>
              Captured: <time>{item.captured_at}</time>
            </p>
            {href && (
              <a href={href} target="_blank" rel="noreferrer">
                Source reference
              </a>
            )}
            {canManage && (
              <div className="inline">
                {privacyReady && correctable(item) && (
                  <Button
                    disabled={busy || !!pending || !!editor}
                    onClick={() => void open(item, "correct")}
                  >
                    Correct evidence
                  </Button>
                )}
                <Button
                  disabled={busy || !!pending || !!editor}
                  onClick={() => void open(item, "redact")}
                >
                  Redact evidence
                </Button>
              </div>
            )}
          </article>
        );
      })}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Checking or saving evidence…</p>}
      {editor && (
        <section
          className="surface section-space"
          aria-label={
            editor.mode === "redact"
              ? "Confirm evidence redaction"
              : "Evidence editor"
          }
        >
          {editor.mode === "redact" ? (
            <>
              <h3>Redact this evidence?</h3>
              {editor.changedSinceSelection && (
                <p role="status">
                  Evidence changed since this list was loaded. Review the
                  current version below before confirming.
                </p>
              )}
              <article aria-label="Evidence selected for redaction">
                <p style={{ whiteSpace: "pre-wrap" }}>
                  {editor.evidence?.expired
                    ? "Evidence retention expired. Content is unavailable. Removal remains available."
                    : editor.evidence?.excerpt}
                </p>
                <p>Evidence {editor.evidence?.id}</p>
                <p>
                  Revision {editor.evidence?.current_revision} · Version{" "}
                  {editor.evidence?.version}
                </p>
                <p>
                  Unverified manual evidence · {editor.evidence?.kind} ·{" "}
                  {editor.evidence?.sourceClass ?? "unknown classification"}
                </p>
                {editor.evidence?.windowStart && (
                  <p>
                    Window: {editor.evidence.windowStart} —{" "}
                    {editor.evidence.windowEnd}
                  </p>
                )}
                {editor.evidence?.limitations && (
                  <p>{editor.evidence.limitations}</p>
                )}
                <p>
                  Captured <time>{editor.evidence?.captured_at}</time>
                </p>
                <p>
                  Observed{" "}
                  {editor.evidence?.observed_at ? (
                    <time>{editor.evidence.observed_at}</time>
                  ) : (
                    "time unknown"
                  )}
                </p>
                {referenceLink(editor.evidence?.reference_url ?? null) && (
                  <a
                    href={
                      referenceLink(editor.evidence?.reference_url ?? null) ??
                      undefined
                    }
                    target="_blank"
                    rel="noreferrer"
                  >
                    Selected source reference
                  </a>
                )}
              </article>
              <p>
                This removes its local text and references, including earlier
                revisions and dependent insights. Downstream updates may remain
                pending.
              </p>
              <Button disabled={busy || !!pending || conflicted} onClick={save}>
                Confirm redaction
              </Button>
            </>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                save();
              }}
            >
              <h3>
                {editor.mode === "create"
                  ? "Add manual evidence"
                  : "Correct manual evidence"}
              </h3>
              {editor.mode === "create" &&
                editor.kind === "manual_customer" &&
                trendsSupported && (
                  <label>
                    Evidence classification
                    <select
                      aria-label="Evidence classification"
                      value={editor.sourceClass ?? "manual_observation"}
                      disabled={
                        busy || !!pending || conflicted || !privacyReady
                      }
                      onChange={(event) =>
                        setEditor({
                          ...editor,
                          sourceClass: event.target.value,
                          explicitClass: true,
                        })
                      }
                    >
                      <option value="manual_observation">
                        Customer observation
                      </option>
                      <option value="manual_review">Customer review</option>
                    </select>
                  </label>
                )}
              {editor.mode === "correct" && (
                <p>
                  Classification: {editor.kind} ·{" "}
                  {editor.sourceClass ?? "unknown"}. Correction preserves this
                  classification.
                </p>
              )}
              {(editor.kind === "trend_source" ||
                editor.detailsEnabled ||
                hasObservationDetails(editor)) && (
                <ObservationFields
                  value={editor}
                  required={editor.kind === "trend_source"}
                  disabled={
                    busy ||
                    !!pending ||
                    conflicted ||
                    !privacyReady ||
                    !trendsSupported
                  }
                  onChange={(fields) => setEditor({ ...editor, ...fields })}
                />
              )}
              {editor.detailsEnabled && !trendsSupported && (
                <p role="status">
                  {editor.kind === "manual_customer"
                    ? "This saved customer record contains observation details."
                    : "This trend draft contains observation details."}
                  Refresh evidence to recheck support before editing or saving
                  them.
                </p>
              )}
              <label>
                Evidence excerpt
                <textarea
                  required
                  maxLength={10000}
                  value={editor.excerpt}
                  disabled={
                    busy ||
                    !!pending ||
                    conflicted ||
                    !privacyReady ||
                    (editor.detailsEnabled && !trendsSupported)
                  }
                  onChange={(event) =>
                    setEditor({ ...editor, excerpt: event.target.value })
                  }
                />
              </label>
              <label>
                Source URL (optional)
                <input
                  maxLength={2048}
                  value={editor.referenceUrl}
                  disabled={
                    busy ||
                    !!pending ||
                    conflicted ||
                    !privacyReady ||
                    (editor.detailsEnabled && !trendsSupported)
                  }
                  onChange={(event) =>
                    setEditor({ ...editor, referenceUrl: event.target.value })
                  }
                />
              </label>
              <label>
                {editor.kind === "trend_source"
                  ? "Observed at (optional, UTC)"
                  : "Observed at (optional, include timezone)"}
                <input
                  placeholder={
                    editor.kind === "trend_source"
                      ? "2026-01-03T12:00:00Z"
                      : "2026-12-13T10:00:00+11:00"
                  }
                  value={editor.observedAt}
                  disabled={
                    busy ||
                    !!pending ||
                    conflicted ||
                    !privacyReady ||
                    (editor.detailsEnabled && !trendsSupported)
                  }
                  onChange={(event) =>
                    setEditor({ ...editor, observedAt: event.target.value })
                  }
                />
              </label>
              <Button
                type="submit"
                disabled={
                  busy ||
                  !!pending ||
                  conflicted ||
                  !privacyReady ||
                  !editor.excerpt.trim() ||
                  ((editor.kind === "trend_source" ||
                    editor.explicitClass ||
                    editor.detailsEnabled) &&
                    !trendsSupported)
                }
              >
                Save evidence
              </Button>
            </form>
          )}
          {conflicted && (
            <p>
              The evidence changed or this command conflicts. Close and reopen
              the current evidence before trying again.
            </p>
          )}
          {closeReview && (
            <section
              aria-label={
                editor.kind === "trend_source"
                  ? "Review trend dismissal"
                  : "Review customer evidence dismissal"
              }
            >
              <p>Closing discards unsaved evidence edits.</p>
              <Button
                disabled={busy || !!pending}
                onClick={() => {
                  selection.current = null;
                  setEditor(null);
                  setCloseReview(false);
                  setError("");
                  setConflicted(false);
                }}
              >
                {editor.kind === "trend_source"
                  ? "Discard trend edits"
                  : "Discard customer evidence edits"}
              </Button>
              <Button onClick={() => setCloseReview(false)}>
                {editor.kind === "trend_source"
                  ? "Keep editing trend"
                  : "Keep editing customer evidence"}
              </Button>
            </section>
          )}
          <Button
            disabled={busy || !!pending}
            onClick={() => {
              if (
                (editor.kind === "trend_source" || editor.detailsEnabled) &&
                editor.mode !== "redact" &&
                (editor.mode === "create"
                  ? !!(
                      editor.excerpt ||
                      editor.referenceUrl ||
                      editor.observedAt ||
                      hasObservationDetails(editor)
                    )
                  : editor.excerpt !== editor.evidence?.excerpt ||
                    editor.referenceUrl !==
                      (editor.evidence?.reference_url ?? "") ||
                    editor.observedAt !==
                      (editor.evidence?.observed_at ?? "") ||
                    editor.windowStart !==
                      (editor.evidence?.windowStart ?? "") ||
                    editor.windowEnd !== (editor.evidence?.windowEnd ?? "") ||
                    editor.limitations !== (editor.evidence?.limitations ?? ""))
              ) {
                setCloseReview(true);
                return;
              }
              selection.current = null;
              setEditor(null);
              setConflicted(false);
              setError("");
            }}
          >
            Close evidence editor
          </Button>
        </section>
      )}
      {pending &&
        !busy &&
        !loading &&
        pending.method !== "DELETE" &&
        !privacyReady && (
          <p role="status">
            The outcome is uncertain. Refresh evidence to recheck whether the
            same request can be retried.
          </p>
        )}
      {pending &&
        !busy &&
        !loading &&
        (pending.method === "DELETE" || privacyReady) && (
          <p>
            The outcome is uncertain. Retry the same command before starting
            another change.{" "}
            <Button
              disabled={
                pending.method !== "DELETE" &&
                pending.requiresTrendSupport &&
                !trendsSupported
              }
              onClick={() => void execute(pending)}
            >
              Retry exact command
            </Button>
          </p>
        )}
    </section>
  );
}
