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

type Evidence = {
  id: string;
  kind: string;
  origin: string;
  sourceClass: string | null;
  excerpt: string;
  reference_url: string | null;
  observed_at: string | null;
  captured_at: string;
  current_revision: number;
  version: number;
  provider: string | null;
  provider_version: string | null;
};
type HistoryPage = { items: Evidence[]; nextCursor: string | null };
function historyPage(value: HistoryPage): HistoryPage {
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
type Editor = {
  selection?: object;
  changedSinceSelection?: boolean;
  mode: "create" | "correct" | "redact";
  evidence: Evidence | null;
  excerpt: string;
  referenceUrl: string;
  observedAt: string;
};
type Command = { path: string; method: string; body: string; key: string };
const path = "/api/intelligence/workspaces/:workspaceId/evidence";
const manual = (item: Evidence) =>
  item.kind === "manual_customer" && item.origin === "manual";
const correctable = (item: Evidence) =>
  manual(item) &&
  ["manual_observation", "manual_review"].includes(item.sourceClass ?? "") &&
  item.provider === null &&
  item.provider_version === null;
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
  const privacyRef = useRef(false);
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
        requestRef.current<HistoryPage>(`${path}?view=manual&limit=25`),
        requestRef.current<{ research?: { privacy?: boolean } }>(
          "/api/intelligence/workspaces/:workspaceId/capabilities",
        ),
      ]);
      if (!currentRef.current() || sequence.current !== attempt) return;
      const ready =
        capabilities.status === "fulfilled" &&
        capabilities.value.research?.privacy === true;
      privacyRef.current = ready;
      setPrivacyReady(ready);
      if (evidence.status === "fulfilled") {
        try {
          const page = historyPage(evidence.value);
          setItems(page.items);
          setNextCursor(page.nextCursor);
        } catch (cause) {
          setReadError(message(cause));
        }
      } else {
        setItems([]);
        setReadError(message(evidence.reason));
      }
    } finally {
      if (historyFlight.current === flight) historyFlight.current = null;
      if (currentRef.current() && sequence.current === attempt)
        setLoading(false);
    }
  }, []);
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
          `${path}?view=manual&limit=25&cursor=${encodeURIComponent(cursor)}`,
        ),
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
      setItems((previous) => {
        const known = new Set(previous.map((item) => item.id));
        return [
          ...previous,
          ...page.items.filter((item) => !known.has(item.id)),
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
      busyRef.current ||
      pending ||
      (mode === "correct" && !privacyRef.current)
    )
      return;
    const selected = {};
    selection.current = selected;
    busyRef.current = true;
    setBusy(true);
    setEditor(null);
    setError("");
    setNotice("");
    try {
      const current = await requestRef.current<Evidence>(
        `${path}/${encodeURIComponent(item.id)}`,
      );
      if (
        lastInvalidation.current !== invalidation ||
        selection.current !== selected ||
        !isCurrent(true) ||
        (mode === "correct" && !privacyRef.current)
      )
        return;
      if (
        current.id !== item.id ||
        !manual(current) ||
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
        evidence: current,
        excerpt: current.excerpt,
        referenceUrl: current.reference_url ?? "",
        observedAt: current.observed_at ?? "",
      });
    } catch (cause) {
      if (
        selection.current === selected &&
        lastInvalidation.current === invalidation &&
        isCurrent()
      )
        setError(message(cause));
    } finally {
      if (isCurrent()) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }
  async function execute(command: Command) {
    if (
      !isCurrent(true) ||
      busyRef.current ||
      (command.method !== "DELETE" && !privacyRef.current)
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
      } else setNotice("Evidence saved.");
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
    let body: unknown;
    if (editor.mode === "redact")
      body = { expectedVersion: editor.evidence?.version };
    else {
      let observedAt: string | null = null;
      if (editor.observedAt.trim()) {
        const date = new Date(editor.observedAt);
        if (!Number.isFinite(date.getTime())) {
          setError("Enter a valid observation date and time.");
          return;
        }
        observedAt = date.toISOString();
      }
      body = {
        excerpt: editor.excerpt.trim(),
        referenceUrl: editor.referenceUrl.trim() || null,
        observedAt,
        ...(editor.evidence
          ? { expectedVersion: editor.evidence.version }
          : {}),
      };
    }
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
      body: JSON.stringify(body),
      key: crypto.randomUUID(),
    });
  }
  return (
    <section className="surface section-space" aria-label="Manual evidence">
      <div className="split-heading">
        <h2>Manual evidence</h2>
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
          {canManage && privacyReady && (
            <Button
              disabled={busy || !!pending}
              onClick={() => {
                if (!isCurrent(true) || !privacyRef.current) return;
                selection.current = null;
                setError("");
                setNotice("");
                setConflicted(false);
                setEditor({
                  mode: "create",
                  evidence: null,
                  excerpt: "",
                  referenceUrl: "",
                  observedAt: "",
                });
              }}
            >
              Add manual evidence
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
            <p style={{ whiteSpace: "pre-wrap" }}>{item.excerpt}</p>
            <p className="muted">
              Unverified manual evidence · Revision {item.current_revision}
            </p>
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
                    disabled={busy || !!pending}
                    onClick={() => void open(item, "correct")}
                  >
                    Correct evidence
                  </Button>
                )}
                <Button
                  disabled={busy || !!pending}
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
                  {editor.evidence?.excerpt}
                </p>
                <p>Evidence {editor.evidence?.id}</p>
                <p>
                  Revision {editor.evidence?.current_revision} · Version{" "}
                  {editor.evidence?.version}
                </p>
                <p>Unverified manual evidence</p>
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
              <label>
                Evidence excerpt
                <textarea
                  required
                  maxLength={10000}
                  value={editor.excerpt}
                  disabled={busy || !!pending || conflicted || !privacyReady}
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
                  disabled={busy || !!pending || conflicted || !privacyReady}
                  onChange={(event) =>
                    setEditor({ ...editor, referenceUrl: event.target.value })
                  }
                />
              </label>
              <label>
                Observed at (optional, include timezone)
                <input
                  placeholder="2026-12-13T10:00:00+11:00"
                  value={editor.observedAt}
                  disabled={busy || !!pending || conflicted || !privacyReady}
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
                  !editor.excerpt.trim()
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
          <Button
            disabled={busy || !!pending}
            onClick={() => {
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
            <Button onClick={() => void execute(pending)}>
              Retry exact command
            </Button>
          </p>
        )}
    </section>
  );
}
