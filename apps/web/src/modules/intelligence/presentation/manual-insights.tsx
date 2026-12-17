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
import {
  ManualCitationHistory,
  manualTrendCitationReady,
} from "./manual-citation-history";
import { useManualExpiry } from "./manual-expiry";
import {
  assertManualText,
  encodeManualCommand,
  hasObservationDetails,
  type ObservationDraft,
  ObservationFields,
  observationDraft,
  observationInput,
} from "./manual-observation-fields";

type Source = { evidence_id: string; revision: number };
type Insight = {
  id: string;
  kind: string;
  derivation: string;
  title: string;
  body: string;
  status: string;
  version: number;
  sources?: Source[];
  expired?: boolean;
  windowStart?: string | null;
  windowEnd?: string | null;
  limitations?: string | null;
  method?: string | null;
  sampleCount?: number | null;
};
type InsightPage = { items: Insight[]; nextCursor: string | null };
function historyKeyUnavailable(cause: unknown) {
  return (
    cause instanceof ApiError &&
    cause.status === 503 &&
    cause.code === "PROVIDER_UNAVAILABLE" &&
    cause.fields?.history === "key_unavailable"
  );
}
function insightPage(
  value: InsightPage,
  kind: "customer" | "trend",
): InsightPage {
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
        item.kind !== kind ||
        typeof item.id !== "string" ||
        !item.id ||
        !Number.isSafeInteger(item.version) ||
        item.version < 1,
    ) ||
    new Set(value.items.map((item) => item.id)).size !== value.items.length
  )
    throw Error("Insight history could not be verified. Refresh insights.");
  return value;
}
type Evidence = {
  id: string;
  kind: string;
  origin: string;
  excerpt: string;
  expired?: boolean;
  current_revision: number;
  windowStart?: string | null;
  windowEnd?: string | null;
  limitations?: string | null;
};
type Selection = { evidenceId: string; revision: number };
type Editor = ObservationDraft & {
  kind: "customer" | "trend";
  detailsEnabled: boolean;
  title: string;
  body: string;
  sources: Selection[];
};
type Command = {
  path: string;
  method: string;
  body: string;
  key: string;
  notice: string;
  sourceIds?: string[];
  requiresTrendSupport?: boolean;
};
const base = "/api/intelligence/workspaces/:workspaceId";
const insights = `${base}/insights`;
const message = (cause: unknown) =>
  cause instanceof Error
    ? cause.message
    : "Insights are unavailable. Refresh to retry.";
const customerEvidence = (item: Evidence) => item.kind === "manual_customer";

const refsFor = (record: Insight | null, draft: Editor | null) => [
  ...(record?.sources ?? []).map((ref) => ({
    evidenceId: ref.evidence_id,
    revision: ref.revision,
  })),
  ...(draft?.sources ?? []),
];

export function ManualInsightsClient({
  evidenceGeneration = 0,
  evidencePending = false,
  redactedEvidenceId,
  onRedacted,
}: {
  evidenceGeneration?: number;
  evidencePending?: boolean;
  redactedEvidenceId?: string;
  onRedacted?: () => void;
}) {
  const workspace = useWorkspace();
  if (
    workspace.status !== "ready" ||
    !workspace.actor ||
    !workspace.selectedWorkspace
  )
    return null;
  return (
    <ManualInsights
      key={[
        workspace.actor.id,
        workspace.selectedWorkspace.id,
        workspace.generation,
        workspace.selectedWorkspace.role,
      ].join("\u0000")}
      evidenceGeneration={evidenceGeneration}
      evidencePending={evidencePending}
      redactedEvidenceId={redactedEvidenceId}
      onRedacted={onRedacted}
    />
  );
}

function ManualInsights({
  evidenceGeneration,
  evidencePending,
  redactedEvidenceId,
  onRedacted,
}: {
  evidenceGeneration: number;
  evidencePending: boolean;
  redactedEvidenceId?: string;
  onRedacted?: () => void;
}) {
  const workspace = useWorkspace();
  const { request } = useWorkspaceApi();
  const onRedactedRef = useRef(onRedacted);
  onRedactedRef.current = onRedacted;
  const requestRef = useRef(request);
  requestRef.current = request;
  const liveWorkspace = useRef(workspace.current);
  liveWorkspace.current = workspace.current;
  const actorId = workspace.actor?.id;
  const workspaceId = workspace.selectedWorkspace?.id;
  const generation = workspace.generation;
  const role = workspace.selectedWorkspace?.role;
  const owner = role === "owner";
  const alive = useRef(true);
  const sequence = useRef(0);
  const busyRef = useRef(false);
  const citationFlight = useRef<object | null>(null);
  const [citationReading, setCitationReading] = useState(false);
  const privacyRef = useRef(false);
  const trendsRef = useRef(false);
  const [trendsSupported, setTrendsSupported] = useState(false);
  const [kind, setKind] = useState<"customer" | "trend">("customer");
  const kindRef = useRef(kind);
  kindRef.current = kind;
  const removedIds = useRef(new Set<string>());
  const knownCitationRevisions = useRef(new Map<string, number>());
  const expiry = useManualExpiry();
  const commandEpoch = useRef(0);
  const evidenceScope = useRef({
    generation: evidenceGeneration,
    pending: evidencePending,
    redactedId: redactedEvidenceId,
  });
  const [displayGeneration, setDisplayGeneration] =
    useState(evidenceGeneration);
  const displayReady =
    !evidencePending &&
    displayGeneration === evidenceGeneration &&
    evidenceScope.current.redactedId === redactedEvidenceId;
  const [privacy, setPrivacy] = useState(false);
  const [items, setItems] = useState<Insight[]>([]);
  const [recentView, setRecentView] = useState(false);
  const recentViewRef = useRef(recentView);
  recentViewRef.current = recentView;
  const [historyKeyMissing, setHistoryKeyMissing] = useState(false);
  const readOnly = recentView || historyKeyMissing;
  const [detailUnverified, setDetailUnverified] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState("");
  const historyFlight = useRef<object | null>(null);
  const historyStale = useRef(false);
  const [recoveryId, setRecoveryId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Insight | null>(null);
  const [evidence, setEvidence] = useState<Evidence[]>([]);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [editorChecked, setEditorChecked] = useState(true);
  const [confirm, setConfirm] = useState<"accept" | "archive" | null>(null);
  const [pending, setPending] = useState<Command | null>(null);
  const [conflicted, setConflicted] = useState(false);
  const [closeReview, setCloseReview] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const view = useRef({ detail, editor, recoveryId });
  view.current = { detail, editor, recoveryId };
  const current = useCallback(
    (manage = false) => {
      const now = liveWorkspace.current();
      return (
        alive.current &&
        now.status === "ready" &&
        now.actor?.id === actorId &&
        now.selectedWorkspace?.id === workspaceId &&
        now.generation === generation &&
        now.selectedWorkspace?.role === role &&
        (!manage || role === "owner")
      );
    },
    [actorId, workspaceId, generation, role],
  );
  // Lists carry no citation IDs. A newly known expiry invalidates every
  // unverified summary, even a page returning during command readback.
  const summaryEpoch = useRef(0);
  const [summariesWithheld, setSummariesWithheld] = useState(false);
  const invalidateSummaries = useCallback(() => {
    summaryEpoch.current++;
    historyStale.current = true;
    historyFlight.current = null;
    setNextCursor(null);
    setLoadingOlder(false);
    setOlderError("");
    setSummariesWithheld(true);
    setItems((rows) => rows.filter((item) => item.expired));
  }, []);
  const choices = useCallback(
    async (refs: Selection[], recent: boolean, attempt: number) => {
      const byId = new Map<string, Evidence>();
      let failed = false;
      let removed = false;

      let listError = "";
      const removals: string[] = [];
      const due = new Set<string>();
      const required = new Set(refs.map((ref) => ref.evidenceId));
      const hasExpired = () =>
        refs.some(
          (ref) => due.has(ref.evidenceId) || expiry?.has(ref.evidenceId),
        );
      if (recent) {
        try {
          const rows = await requestRef.current<Evidence[]>(`${base}/evidence`);
          if (!current() || attempt !== sequence.current) return null;
          for (const row of rows.filter(
            (row) =>
              customerEvidence(row) ||
              (trendsRef.current && row.kind === "trend_source"),
          ))
            if (row.expired) due.add(row.id);
            else if (!removedIds.current.has(row.id) && !expiry?.has(row.id))
              byId.set(row.id, row);
          if ([...due].some((id) => !expiry?.has(id))) {
            invalidateSummaries();
            expiry?.report("insights", due);
          }
        } catch (cause) {
          listError = `Evidence could not be loaded. ${message(cause)}`;
        }
      }
      for (const id of required) {
        if (hasExpired()) break;
        if (!current() || attempt !== sequence.current) return null;
        byId.delete(id);
        if (removedIds.current.has(id)) {
          failed = true;
          removed = true;
          continue;
        }
        try {
          const row = await requestRef.current<Evidence>(
            `${base}/evidence/${encodeURIComponent(id)}`,
          );
          if (!current() || attempt !== sequence.current) return null;
          if (row.id === id && row.expired === true) {
            due.add(id);
            if (!expiry?.has(id)) {
              invalidateSummaries();
              expiry?.report("insights", [id]);
            }
            break;
          } else if (
            row.id === id &&
            (customerEvidence(row) || row.kind === "trend_source")
          ) {
            // Capability loss is not evidence removal. Keep exact heads for a
            // suspended draft, while denying new use until support returns.
            byId.set(id, row);
            if (row.kind === "trend_source" && !trendsRef.current)
              failed = true;
          } else {
            failed = true;
            removed = true;
            removals.push(id);
          }
        } catch (cause) {
          failed = true;
          if (
            cause instanceof ApiError &&
            [401, 403, 404, 410].includes(cause.status)
          ) {
            removed = true;
            removals.push(id);
          }
        }
      }
      if (!current() || attempt !== sequence.current) return null;
      // A sibling can learn of expiry while one of these detail reads is
      // outstanding. A late error or old successful reply cannot undo it.
      const expired = hasExpired();
      if (expired) failed = true;
      for (const id of removals) removedIds.current.add(id);
      if (expired) historyStale.current = true;
      return {
        rows: [...byId.values()].filter(
          (row) =>
            !expiry?.has(row.id) &&
            !due.has(row.id) &&
            row.current_revision >=
              (knownCitationRevisions.current.get(row.id) ?? 0),
        ),
        failed,
        removed,
        expired,
        error:
          (expired
            ? "Citation retention expired. Reload the insight for content-free management."
            : "") ||
          listError ||
          (failed
            ? "Some citations could not be loaded. Reload insight to retry."
            : ""),
      };
    },
    [current, expiry, invalidateSummaries],
  );
  const purge = useCallback((removed = false, keepExpired = false) => {
    historyFlight.current = null;
    setNextCursor(null);
    setLoadingOlder(false);
    setOlderError("");
    setCloseReview(false);
    setItems((rows) => (keepExpired ? rows.filter((row) => row.expired) : []));
    setDetail(null);
    setEditor(null);
    setEvidence([]);
    setConfirm(null);
    setEditorChecked(false);
    view.current = {
      detail: null,
      editor: null,
      recoveryId: view.current.recoveryId,
    };
    if (removed) {
      commandEpoch.current++;
      setPending(null);
      busyRef.current = false;
      setBusy(false);
      onRedactedRef.current?.();
    }
  }, []);
  const reload = useCallback(
    async (reset = false) => {
      const attempt = ++sequence.current;
      const started = summaryEpoch.current;
      historyFlight.current = null;
      historyStale.current = false;
      setNextCursor(null);
      setLoadingOlder(false);
      setOlderError("");

      const retained = reset
        ? { detail: null, editor: null, recoveryId: null }
        : view.current;
      setLoading(true);
      setItems([]);
      setConfirm(null);
      setError("");
      setEditorChecked(!retained.editor);
      // Rereading the list does not change a retained editor's expected version.
      if (reset) {
        setConflicted(false);
        purge();
        setRecoveryId(null);
      }
      privacyRef.current = false;
      setPrivacy(false);
      const [rows, caps] = await Promise.allSettled([
        recentView
          ? requestRef.current<Insight[]>(insights).then((value) => {
              if (
                !Array.isArray(value) ||
                value.length > 100 ||
                value.some(
                  (item) => !item || !["customer", "trend"].includes(item.kind),
                )
              )
                throw Error("Recent insights could not be verified.");
              return insightPage(
                {
                  items: value.filter((item) => item?.kind === kind),
                  nextCursor: null,
                },
                kind,
              );
            })
          : requestRef
              .current<InsightPage>(`${insights}?view=${kind}&limit=25`)
              .then((value) => insightPage(value, kind)),
        requestRef.current<{
          research?: { privacy?: boolean; manualTrends?: boolean };
        }>(`${base}/capabilities`),
      ]);
      if (!current() || sequence.current !== attempt) return;
      // A bounded fallback cannot prove that the command key is available.
      // Keep the original command suspended until a signed read succeeds.
      if (!recentView && rows.status === "fulfilled")
        setHistoryKeyMissing(false);
      if (
        !recentView &&
        rows.status === "rejected" &&
        historyKeyUnavailable(rows.reason)
      )
        setHistoryKeyMissing(true);
      const ready =
        caps.status === "fulfilled" && caps.value.research?.privacy === true;
      privacyRef.current = ready;
      setPrivacy(ready);
      const supported =
        caps.status === "fulfilled" &&
        caps.value.research?.manualTrends === true;
      trendsRef.current = supported;
      setTrendsSupported(supported);
      const checked =
        retained.detail || retained.editor
          ? await choices(
              refsFor(retained.detail, retained.editor),
              !!retained.editor,
              attempt,
            )
          : null;
      if (!current() || sequence.current !== attempt) return;
      const previous = retained.detail;
      const canReadKind = kind !== "trend" || supported;
      let latest =
        previous && rows.status === "fulfilled" && canReadKind
          ? rows.value.items.find((item) => item.id === previous.id)
          : undefined;
      let unavailable = false;
      let unverified = false;
      // Page one may no longer contain a record selected on a later page.
      // Its retention deadline and revision are independent of its citations.
      if (
        previous &&
        retained.editor &&
        !latest &&
        canReadKind &&
        !recentView &&
        !checked?.removed &&
        !checked?.expired
      ) {
        try {
          const saved = await requestRef.current<Insight>(
            `${insights}/${encodeURIComponent(previous.id)}`,
          );
          if (
            saved?.id !== previous.id ||
            saved.kind !== kind ||
            !Number.isSafeInteger(saved.version) ||
            saved.version < 1 ||
            typeof saved.status !== "string"
          )
            throw Error("Invalid insight detail.");
          latest = saved;
        } catch (cause) {
          unavailable =
            cause instanceof ApiError &&
            [401, 403, 404, 410].includes(cause.status);
          unverified = !unavailable;
        }
        if (!current() || sequence.current !== attempt) return;
      }
      setDetailUnverified(unverified);
      if (checked?.removed) {
        purge(true);
        setError(
          checked.error ||
            "A cited source was removed. Local insight content was cleared.",
        );
      } else {
        const currentItems =
          rows.status === "fulfilled"
            ? rows.value.items.filter(
                (item) =>
                  item.kind === kind &&
                  (kind !== "trend" || supported) &&
                  (started === summaryEpoch.current || item.expired),
              )
            : [];
        setItems(currentItems);
        if (
          canReadKind &&
          rows.status === "fulfilled" &&
          started === summaryEpoch.current
        ) {
          setSummariesWithheld(false);
          setNextCursor(rows.value.nextCursor);
        }
        if (rows.status === "rejected") setError(message(rows.reason));
        if (unavailable) {
          purge();
          setItems(currentItems);
          setError(
            "This saved insight is no longer available. Refresh insights to check access.",
          );
        } else if (unverified) {
          setError(
            "Your draft is retained. Refresh insights to verify its saved version before editing.",
          );
        } else if (checked?.expired) {
          purge();
          // This list snapshot predates the later exact citation check. Its
          // rows have no source IDs, so retain only content-free due summaries.
          setItems(currentItems.filter((item) => item.expired));
          setNotice(
            "Content retention expired. Reload insights for current summaries.",
          );
        } else if (previous && latest?.expired) {
          purge();
          setItems(currentItems);
          if (
            canReadKind &&
            rows.status === "fulfilled" &&
            started === summaryEpoch.current
          )
            setNextCursor(rows.value.nextCursor);
          setNotice(
            "Content retention expired. Reload the insight for content-free management.",
          );
        } else if (previous) {
          if (
            !latest ||
            latest.version !== previous.version ||
            latest.status !== previous.status
          ) {
            if (!retained.editor) {
              // The list lacks the exact citations needed for a new command.
              // Keep the ID so the user can reopen the authoritative detail.
              setDetail(null);
              setNotice(
                "The saved insight needs to be reopened. Reload insight to see its current version.",
              );
            } else if (latest) {
              setConflicted(true);
              setError(
                "This insight changed. Your draft is preserved. Copy it before closing and reopening the saved version.",
              );
            }
          }
        }
        if (
          checked &&
          !checked.expired &&
          !unverified &&
          !unavailable &&
          !latest?.expired
        ) {
          setEvidence(checked.rows);
          setEditorChecked(ready && !checked.failed);
          if (checked.error) setError(checked.error);
        }
      }
      setDisplayGeneration(evidenceScope.current.generation);
      setLoading(false);
    },
    [current, choices, purge, kind, recentView],
  );
  async function loadOlder() {
    if (
      !current() ||
      recentViewRef.current ||
      historyKeyMissing ||
      (kind === "trend" && !trendsRef.current) ||
      !displayReady ||
      loading ||
      busyRef.current ||
      citationFlight.current ||
      pending ||
      editor ||
      confirm ||
      historyFlight.current ||
      historyStale.current ||
      !nextCursor
    )
      return;
    const attempt = sequence.current,
      started = summaryEpoch.current,
      cursor = nextCursor,
      flight = {};
    historyFlight.current = flight;
    setLoadingOlder(true);
    setOlderError("");
    try {
      const page = insightPage(
        await requestRef.current<InsightPage>(
          `${insights}?view=${kind}&limit=25&cursor=${encodeURIComponent(cursor)}`,
        ),
        kind,
      );
      if (
        !current() ||
        sequence.current !== attempt ||
        historyFlight.current !== flight ||
        (kind === "trend" && !trendsRef.current) ||
        started !== summaryEpoch.current ||
        historyStale.current
      )
        return;
      if (page.nextCursor === cursor)
        throw Error(
          "Insight history changed. Refresh insights before loading more.",
        );
      if (
        page.items.some(
          (item) => item.expired && item.id === view.current.detail?.id,
        )
      ) {
        setDetail(null);
        setEditor(null);
        setEvidence([]);
        setConfirm(null);
        setEditorChecked(false);
        view.current = {
          detail: null,
          editor: null,
          recoveryId: view.current.recoveryId,
        };
        setNotice(
          "Content retention expired. Reload the insight for content-free management.",
        );
      }
      setItems((previous) => {
        const known = new Set(previous.map((item) => item.id));
        const due = new Map(
          page.items
            .filter((item) => item.expired)
            .map((item) => [item.id, item]),
        );
        return [
          ...previous.map((item) => due.get(item.id) ?? item),
          ...page.items.filter((item) => !known.has(item.id)),
        ];
      });
      setNextCursor(page.nextCursor);
    } catch (cause) {
      if (
        current() &&
        sequence.current === attempt &&
        historyFlight.current === flight
      ) {
        if (historyKeyUnavailable(cause)) {
          setHistoryKeyMissing(true);
          setNextCursor(null);
          return;
        }
        setOlderError(
          cause instanceof ApiError &&
            [400, 409, 410, 422].includes(cause.status)
            ? "History continuation changed. Refresh insights to start again."
            : message(cause),
        );
      }
    } finally {
      if (historyFlight.current === flight) {
        historyFlight.current = null;
        if (current() && sequence.current === attempt) setLoadingOlder(false);
      }
    }
  }
  useLayoutEffect(
    () =>
      expiry?.subscribe("insights", (ids, reason) => {
        if (!current()) return;
        invalidateSummaries();
        if (reason === "removed")
          for (const id of ids) removedIds.current.add(id);
        setEvidence((rows) => rows.filter((row) => !ids.has(row.id)));
        if (
          refsFor(view.current.detail, view.current.editor).some((ref) =>
            ids.has(ref.evidenceId),
          )
        ) {
          // Expiry is not a scrub. Keep the original uncertain command for
          // reconciliation while clearing any previously visible citation.
          purge(reason === "removed", reason !== "removed");
          setNotice(
            reason === "removed"
              ? "A cited source was removed. Reload insights."
              : "Citation retention expired. Reload the insight for content-free management.",
          );
        }
        if (!busyRef.current && !evidenceScope.current.pending) void reload();
      }),
    [expiry, current, purge, reload, invalidateSummaries],
  );
  useEffect(() => {
    alive.current = true;
    void reload();
    return () => {
      alive.current = false;
      sequence.current++;
    };
  }, [reload]);
  useEffect(() => {
    if (
      evidenceScope.current.generation === evidenceGeneration &&
      evidenceScope.current.pending === evidencePending &&
      evidenceScope.current.redactedId === redactedEvidenceId
    )
      return;
    evidenceScope.current = {
      generation: evidenceGeneration,
      pending: evidencePending,
      redactedId: redactedEvidenceId,
    };
    sequence.current++;
    if (redactedEvidenceId) removedIds.current.add(redactedEvidenceId);
    setConfirm(null);
    setEvidence([]);
    setEditorChecked(false);
    if (!pending) {
      busyRef.current = false;
      setBusy(false);
    }
    const affected =
      redactedEvidenceId &&
      (refsFor(view.current.detail, view.current.editor).some(
        (ref) => ref.evidenceId === redactedEvidenceId,
      ) ||
        pending?.sourceIds?.includes(redactedEvidenceId));
    if (affected) {
      purge();
      if (pending) {
        commandEpoch.current++;
        setPending(null);
        busyRef.current = false;
        setBusy(false);
        setNotice(
          "A cited source was redacted. The pending insight command was cleared. Reload insights.",
        );
      }
    }
    if (!evidencePending) void reload();
  }, [
    evidenceGeneration,
    evidencePending,
    redactedEvidenceId,
    pending,
    reload,
    purge,
  ]);

  async function open(item?: Pick<Insight, "id">) {
    if (
      !current() ||
      (!item && (recentViewRef.current || historyKeyMissing)) ||
      kind !== kindRef.current ||
      busyRef.current ||
      citationFlight.current ||
      historyFlight.current ||
      pending ||
      evidencePending ||
      editor ||
      (kind === "trend" && !trendsRef.current)
    )
      return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    setDetail(null);
    setRecoveryId(null);
    setEditor(null);
    setEvidence([]);
    setConfirm(null);
    setConflicted(false);
    setDetailUnverified(false);
    const attempt = ++sequence.current;
    setRecoveryId(item?.id ?? null);
    try {
      const loaded = item
        ? await requestRef.current<Insight>(
            `${insights}/${encodeURIComponent(item.id)}`,
          )
        : null;
      if (!current() || attempt !== sequence.current) return;
      if (loaded && (loaded.kind !== kind || loaded.id !== item?.id))
        throw Error("This insight is unavailable here.");
      const checked = await choices(refsFor(loaded, null), !loaded, attempt);
      if (!checked || !current() || attempt !== sequence.current) return;
      setEvidence(checked.rows);
      if (checked.error) setError(checked.error);
      if (checked.removed) purge(true);
      else if (checked.expired) {
        purge();
        setError(checked.error);
      } else {
        setDetail(loaded);
        if (loaded)
          setItems((rows) =>
            loaded.status === "archived"
              ? rows.filter((row) => row.id !== loaded.id)
              : rows.map((row) => (row.id === loaded.id ? loaded : row)),
          );
      }
      if (!loaded && current(true) && privacyRef.current) {
        setEditor({
          kind,
          detailsEnabled: kind === "trend",
          ...observationDraft(),
          title: "",
          body: "",
          sources: [],
        });
        setEditorChecked(true);
      }
    } catch (cause) {
      if (current() && attempt === sequence.current) setError(message(cause));
    } finally {
      if (current() && attempt === sequence.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }
  const citesTrend = (ids: string[]) =>
    ids.some((id) =>
      evidence.some((row) => row.id === id && row.kind === "trend_source"),
    );
  async function checkEditor(start: boolean) {
    const record = view.current.detail;
    const draft =
      start && record
        ? {
            kind: record.kind as "customer" | "trend",
            detailsEnabled:
              record.kind === "trend" ||
              hasObservationDetails(observationDraft(record)),
            ...observationDraft(record),
            title: record.title,
            body: record.body,
            sources: refsFor(record, null),
          }
        : view.current.editor;
    if (
      !draft ||
      detailUnverified ||
      historyKeyMissing ||
      recentViewRef.current ||
      record?.expired ||
      loading ||
      !displayReady ||
      !current(true) ||
      !privacyRef.current ||
      ((draft.kind === "trend" ||
        draft.detailsEnabled ||
        citesTrend(draft.sources.map((ref) => ref.evidenceId))) &&
        !trendsRef.current) ||
      busyRef.current ||
      citationFlight.current ||
      pending ||
      evidencePending
    )
      return;
    const attempt = ++sequence.current;
    busyRef.current = true;
    setBusy(true);
    setConfirm(null);
    setError("");
    setEditorChecked(false);
    try {
      const checked = await choices(refsFor(record, draft), true, attempt);
      if (!checked || !current(true) || sequence.current !== attempt) return;
      if (checked.removed) {
        purge(true);
        setError(
          checked.error ||
            "A cited source was removed. Local insight content was cleared.",
        );
      } else if (checked.expired) {
        purge();
        setError(checked.error);
      } else {
        setEvidence(checked.rows);
        setEditor(draft);
        setEditorChecked(!checked.failed);
        if (checked.error) setError(checked.error);
      }
    } finally {
      if (current() && sequence.current === attempt) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }
  const validSources = (sources: Selection[]) =>
    sources.length > 0 &&
    sources.length <= 100 &&
    new Set(sources.map((ref) => ref.evidenceId)).size === sources.length &&
    sources.every((ref) =>
      evidence.some(
        (row) =>
          !row.expired &&
          manualTrendCitationReady(row) &&
          row.id === ref.evidenceId &&
          row.current_revision === ref.revision &&
          ref.revision >=
            (knownCitationRevisions.current.get(ref.evidenceId) ?? 0) &&
          (row.kind !== "trend_source" || trendsSupported),
      ),
    );
  const selectedSources = (detail?.sources ?? []).map((ref) => ({
    evidenceId: ref.evidence_id,
    revision: ref.revision,
  }));
  async function execute(command: Command) {
    const archive = JSON.parse(command.body).action === "archive";
    if (
      !current(true) ||
      recentViewRef.current ||
      historyKeyMissing ||
      (!pending && !archive && detail?.expired) ||
      busyRef.current ||
      citationFlight.current ||
      historyFlight.current ||
      evidenceScope.current.pending ||
      !displayReady ||
      loading ||
      (!archive &&
        (!privacyRef.current ||
          ((command.requiresTrendSupport ||
            citesTrend(command.sourceIds ?? [])) &&
            !trendsRef.current)))
    )
      return;
    if (
      !pending &&
      JSON.parse(command.body).action === "accept" &&
      !validSources(selectedSources)
    )
      return;
    if (
      !pending &&
      JSON.parse(command.body).action === "accept" &&
      detail &&
      (detail.kind === "trend" ||
        hasObservationDetails(observationDraft(detail)))
    ) {
      try {
        if (!trendsRef.current)
          throw Error("Manual trend support is unavailable. Refresh insights.");
        observationInput(
          observationDraft(detail),
          detail.kind === "trend",
          true,
        );
      } catch (cause) {
        setError(message(cause));
        return;
      }
    }
    const epoch = commandEpoch.current;
    busyRef.current = true;
    setBusy(true);
    setError("");
    setPending(command);
    try {
      const result = await requestRef.current<{ expired?: boolean }>(
        command.path,
        {
          method: command.method,
          body: command.body,
          headers: { "Idempotency-Key": command.key },
        },
      );
      if (!current(true) || commandEpoch.current !== epoch) return;
      setPending(null);
      setNotice(
        result?.expired === true
          ? "Earlier insight command recorded. Content retention has expired."
          : command.notice,
      );
      await reload(true);
    } catch (cause) {
      if (!current() || commandEpoch.current !== epoch) return;
      if (
        cause instanceof ApiError &&
        cause.status === 409 &&
        cause.code === "CONFLICT" &&
        cause.fields?.content === "expired"
      ) {
        sequence.current++;
        setLoading(false);
        setPending(null);
        purge();
        setConflicted(false);
        setError("");
        setNotice(
          "Content retention expired. Refresh insights for content-free management.",
        );
        return;
      }
      if (cause instanceof ApiError && cause.fields?.receipt === "redacted") {
        // A scrubbed receipt does not identify which of its sources was erased.
        // Clear the whole view, then require a fresh read before reuse.
        purge(true);
        setRecoveryId(null);
        setNotice(
          "The receipt was redacted. Local insight content and the pending command were cleared.",
        );
        setError("");
        return;
      }
      setError(message(cause));
      if (
        cause instanceof ApiError &&
        cause.status >= 400 &&
        cause.status < 500
      ) {
        setPending(null);
        setConflicted(![400, 413, 422].includes(cause.status));
        if ([401, 403, 404].includes(cause.status)) {
          setDetail(null);
          setEditor(null);
          setEvidence([]);
          setItems([]);
        }
      }
    } finally {
      if (current() && commandEpoch.current === epoch) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }
  function save() {
    if (
      !editor ||
      detailUnverified ||
      historyKeyMissing ||
      recentViewRef.current ||
      !current(true) ||
      !privacyRef.current ||
      busyRef.current ||
      citationFlight.current ||
      pending ||
      conflicted ||
      !editorChecked ||
      !validSources(editor.sources)
    )
      return;
    try {
      assertManualText([editor.title, editor.body]);
      const hasMetadata =
        editor.kind === "trend" ||
        editor.detailsEnabled ||
        hasObservationDetails(editor);
      const requiresTrendSupport =
        hasMetadata || citesTrend(editor.sources.map((ref) => ref.evidenceId));
      if (requiresTrendSupport && !trendsRef.current)
        throw Error("Manual trend support is unavailable. Refresh insights.");
      const body = {
        title: editor.title.trim(),
        body: editor.body.trim(),
        sources: editor.sources,
        ...(hasMetadata
          ? observationInput(editor, editor.kind === "trend", true)
          : {}),
        ...(detail
          ? { action: "edit", expectedVersion: detail.version }
          : { kind: editor.kind }),
      };
      const encoded = encodeManualCommand(body);
      void execute({
        path: detail
          ? `${insights}/${encodeURIComponent(detail.id)}`
          : insights,
        method: detail ? "PATCH" : "POST",
        body: encoded,
        key: crypto.randomUUID(),
        notice: "Insight saved.",
        sourceIds: editor.sources.map((source) => source.evidenceId),
        requiresTrendSupport,
      });
    } catch (cause) {
      setError(message(cause));
    }
  }
  const switchKind = (next: "customer" | "trend") => {
    if (next === kindRef.current) return;
    if (
      editor ||
      pending ||
      busyRef.current ||
      loading ||
      confirm ||
      !current() ||
      (next === "trend" && !trendsRef.current)
    )
      return;
    sequence.current++;
    kindRef.current = next;
    privacyRef.current = false;
    setPrivacy(false);
    purge();
    setRecoveryId(null);
    setError("");
    setNotice("");
    setKind(next);
  };
  const trendMetadataReady = (() => {
    if (
      !detail ||
      (detail.kind !== "trend" &&
        !hasObservationDetails(observationDraft(detail)))
    )
      return true;
    try {
      observationInput(observationDraft(detail), detail.kind === "trend", true);
      return trendsSupported;
    } catch {
      return false;
    }
  })();
  const locked =
    loading ||
    loadingOlder ||
    busy ||
    citationReading ||
    !!pending ||
    conflicted;
  return (
    <section
      className="surface section-space"
      aria-label={kind === "trend" ? "Trend insights" : "Customer insights"}
    >
      <div className="split-heading">
        <h2>{kind === "trend" ? "Trend insights" : "Customer insights"}</h2>
        <div className="inline">
          <Button
            disabled={busy || citationReading || loading || !displayReady}
            onClick={() => void reload()}
          >
            Refresh insights
          </Button>
          {(trendsSupported || kind === "trend") && (
            <>
              <Button
                disabled={!!editor || !!pending || busy || loading || !!confirm}
                onClick={() => switchKind("customer")}
              >
                Customer insights
              </Button>
              <Button
                disabled={
                  !!editor ||
                  !!pending ||
                  busy ||
                  loading ||
                  !!confirm ||
                  !trendsSupported
                }
                onClick={() => switchKind("trend")}
              >
                Trend insights
              </Button>
            </>
          )}
          {owner &&
            privacy &&
            !readOnly &&
            (kind !== "trend" || trendsSupported) && (
              <Button
                disabled={
                  busy ||
                  loadingOlder ||
                  !!pending ||
                  loading ||
                  !displayReady ||
                  !!editor
                }
                onClick={() => void open()}
              >
                {kind === "trend"
                  ? "Add trend insight"
                  : "Add customer insight"}
              </Button>
            )}
        </div>
      </div>
      {(historyKeyMissing || recentView) && (
        <section aria-label="Insight read recovery">
          {recentView ? (
            <>
              <p>
                Recent read-only view covers the latest 100 insights across both
                kinds. Older records may be absent.
              </p>
              {editor && (
                <p>Your draft is retained. Return to history to review it.</p>
              )}
            </>
          ) : (
            <p>
              Signed history is unavailable. You can deliberately read the
              bounded recent view.
            </p>
          )}
          {!recentView && editor && (
            <p>Your draft is retained. Restore signed history to review it.</p>
          )}
          <Button
            disabled={busy || loading}
            onClick={() => {
              if (!current() || busyRef.current || loading) return;
              sequence.current++;
              historyFlight.current = null;
              setLoadingOlder(false);
              setNextCursor(null);
              setItems([]);
              setConfirm(null);
              setEditorChecked(false);
              recentViewRef.current = !recentView;
              setRecentView(!recentView);
            }}
          >
            {recentView ? "Return to insight history" : "Read recent insights"}
          </Button>
        </section>
      )}
      <p className="muted">
        {kind === "trend"
          ? "Trend hypothesis history"
          : "Customer insight history"}
        . Manual interpretations are owner-authored and unverified. Sharing is
        disabled.
      </p>
      {evidencePending && (
        <p role="status">
          Customer insights are paused while an evidence change is unresolved.
        </p>
      )}
      {!privacy && (
        <p className="muted">
          Private insight authoring and acceptance are currently unavailable.
          Existing insights remain readable and owners can archive them.
        </p>
      )}
      {loading && <p role="status">Loading insights…</p>}
      {displayReady && !loading && kind === "trend" && !trendsSupported && (
        <p role="status">
          Trend history is unavailable. Refresh insights to recheck support.
        </p>
      )}
      {displayReady && !loading && summariesWithheld && (
        <p role="status">
          Some insights are hidden because evidence expired. Refresh insights to
          check the current list.
        </p>
      )}
      {displayReady && olderError && <p role="alert">{olderError}</p>}
      {displayReady && nextCursor && (
        <Button
          disabled={
            loading ||
            busy ||
            loadingOlder ||
            !!pending ||
            !!editor ||
            !!confirm
          }
          onClick={() => void loadOlder()}
        >
          {loadingOlder
            ? "Loading older insights…"
            : olderError
              ? "Retry older insights"
              : "Load older insights"}
        </Button>
      )}
      {displayReady &&
        !loading &&
        !error &&
        !summariesWithheld &&
        (kind !== "trend" || trendsSupported) &&
        items.length === 0 && (
          <p>
            {kind === "trend"
              ? "No recent trend insights."
              : "No recent customer insights."}
          </p>
        )}
      {displayReady &&
        items.map((item) => (
          <article key={item.id} className="surface section-space">
            <h3>{item.expired ? "Expired insight" : item.title}</h3>
            <p>
              {item.derivation === "manual"
                ? "Manual interpretation"
                : "Provider-derived insight"}{" "}
              · {item.status} · Version {item.version}
            </p>
            <Button
              disabled={busy || loadingOlder || !!pending || !!editor}
              onClick={() => void open(item)}
            >
              Open insight
            </Button>
          </article>
        ))}
      {error && <p role="alert">{error}</p>}
      {displayReady && recoveryId && (
        <Button
          disabled={loading || busy || !!pending || !!editor}
          onClick={() => void open({ id: recoveryId })}
        >
          Reload insight
        </Button>
      )}
      {notice && <p role="status">{notice}</p>}
      {busy && <p role="status">Checking or saving insight…</p>}
      {displayReady && !loading && detail && !editor && (
        <section className="surface section-space" aria-label="Insight detail">
          <h3>{detail.expired ? "Expired insight" : detail.title}</h3>
          {detail.expired ? (
            <p>
              Insight retention expired. Content is unavailable. Archiving
              remains available.
            </p>
          ) : (
            <p style={{ whiteSpace: "pre-wrap" }}>{detail.body}</p>
          )}
          <p>
            {detail.derivation === "manual"
              ? "Manual interpretation"
              : "Provider-derived insight"}{" "}
            · {detail.status} · Version {detail.version}
          </p>
          {detail.kind === "customer" &&
            hasObservationDetails(observationDraft(detail)) &&
            !trendsSupported && (
              <p role="status">
                Observation detail support is unavailable. Refresh insights
                before editing or accepting this enriched customer record. It
                remains readable and can be archived.
              </p>
            )}
          {detail.kind === "customer" &&
            trendsSupported &&
            detail.sampleCount != null &&
            !detail.method?.trim() && (
              <p role="status">
                A customer sample count requires an owner-supplied method before
                acceptance.
              </p>
            )}
          {detail.windowStart && (
            <p>
              Window: {detail.windowStart} — {detail.windowEnd}
            </p>
          )}
          {detail.limitations && <p>{detail.limitations}</p>}
          {detail.method && <p>Method: {detail.method}</p>}
          {detail.sampleCount != null && (
            <p>Owner-reported sample count: {detail.sampleCount}</p>
          )}
          {detail.kind === "trend" && (
            <p>
              Unverified hypothesis. Acceptance is editorial judgement; sharing
              is disabled.
            </p>
          )}
          {!detail.expired &&
            detail.kind === "trend" &&
            !trendMetadataReady && (
              <p role="status">
                This hypothesis requires complete valid observation bounds and
                limitations before acceptance. Edit and save the current
                version.
              </p>
            )}
          {(detail.sources ?? []).map((ref) => {
            const row = evidence.find(
              (item) =>
                item.id === ref.evidence_id &&
                item.current_revision === ref.revision,
            );
            return (
              <p key={ref.evidence_id}>
                Citation {ref.evidence_id} · Revision {ref.revision} ·{" "}
                {row
                  ? `${row.excerpt} · ${row.origin === "manual" ? "Unverified manual evidence" : "Unverified provider source"}`
                  : "Source revision unavailable. Reload insight or edit its citations."}
              </p>
            );
          })}
          {owner && !readOnly && (
            <div className="inline">
              {privacy &&
                !detail.expired &&
                detail.derivation === "manual" &&
                detail.status !== "archived" && (
                  <Button
                    disabled={
                      locked ||
                      ((detail.kind === "trend" ||
                        hasObservationDetails(observationDraft(detail)) ||
                        citesTrend(
                          selectedSources.map((source) => source.evidenceId),
                        )) &&
                        !trendsSupported)
                    }
                    onClick={() => void checkEditor(true)}
                  >
                    Edit insight
                  </Button>
                )}
              {privacy &&
                !detail.expired &&
                detail.derivation === "manual" &&
                ["draft", "stale"].includes(detail.status) && (
                  <Button
                    disabled={
                      locked ||
                      !validSources(selectedSources) ||
                      !trendMetadataReady
                    }
                    onClick={() => setConfirm("accept")}
                  >
                    Accept insight
                  </Button>
                )}
              {detail.status !== "archived" && (
                <Button disabled={locked} onClick={() => setConfirm("archive")}>
                  Archive insight
                </Button>
              )}
            </div>
          )}
        </section>
      )}
      {displayReady &&
        !readOnly &&
        !detailUnverified &&
        editor &&
        (!editorChecked || !privacy) && (
          <Button
            disabled={loading || busy || !!pending || !privacy}
            onClick={() => void checkEditor(false)}
          >
            Recheck draft sources
          </Button>
        )}
      {displayReady &&
        !readOnly &&
        editor?.detailsEnabled &&
        !trendsSupported && (
          <p role="status">
            {editor.kind === "customer"
              ? "This saved customer record contains observation details."
              : "This trend draft contains observation details."}{" "}
            Refresh insights to recheck support before editing or saving them.
          </p>
        )}
      {displayReady &&
        !readOnly &&
        !detailUnverified &&
        editor &&
        editorChecked &&
        privacy &&
        ((editor.kind !== "trend" && !editor.detailsEnabled) ||
          trendsSupported) && (
          <form
            className="surface section-space"
            aria-label="Insight editor"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            {(editor.kind === "trend" ||
              editor.detailsEnabled ||
              hasObservationDetails(editor)) && (
              <ObservationFields
                value={editor}
                insight
                required={editor.kind === "trend"}
                disabled={locked || !privacy || !trendsSupported}
                onChange={(fields) => setEditor({ ...editor, ...fields })}
              />
            )}
            <label>
              Insight title
              <input
                required
                maxLength={200}
                value={editor.title}
                disabled={locked || !privacy}
                onChange={(event) =>
                  setEditor({ ...editor, title: event.target.value })
                }
              />
            </label>
            <label>
              Insight body
              <textarea
                required
                maxLength={10000}
                value={editor.body}
                disabled={locked || !privacy}
                onChange={(event) =>
                  setEditor({ ...editor, body: event.target.value })
                }
              />
            </label>
            <Button
              type="button"
              disabled={locked || !privacy}
              onClick={() => void checkEditor(false)}
            >
              Reload evidence choices
            </Button>
            <ManualCitationHistory
              key={evidenceGeneration}
              trends={trendsSupported}
              disabled={locked || !privacy}
              invalidation={summaryEpoch.current}
              canSelect={(id) =>
                !!view.current.editor &&
                (view.current.editor.sources.length < 100 ||
                  view.current.editor.sources.some(
                    (ref) => ref.evidenceId === id,
                  ))
              }
              minimumRevision={(id) =>
                knownCitationRevisions.current.get(id) ?? 0
              }
              onHeads={(heads) => {
                if (!current()) return;
                for (const row of heads)
                  knownCitationRevisions.current.set(
                    row.id,
                    Math.max(
                      row.current_revision,
                      knownCitationRevisions.current.get(row.id) ?? 0,
                    ),
                  );
                setEvidence((rows) =>
                  rows.filter(
                    (row) =>
                      row.current_revision >=
                      (knownCitationRevisions.current.get(row.id) ?? 0),
                  ),
                );
                if (
                  view.current.editor?.sources.some(
                    (ref) =>
                      ref.revision <
                      (knownCitationRevisions.current.get(ref.evidenceId) ?? 0),
                  )
                )
                  setNotice(
                    "A selected source changed. Review its current revision before saving.",
                  );
              }}
              onKeyUnavailable={() => {
                if (!current()) return;
                setHistoryKeyMissing(true);
                setNextCursor(null);
                setConfirm(null);
              }}
              isUnavailable={(id) =>
                removedIds.current.has(id) || !!expiry?.has(id)
              }
              current={() =>
                current(true) && displayReady && privacyRef.current
              }
              onReading={(token, reading, id) => {
                if (reading) {
                  citationFlight.current = token;
                  setCitationReading(true);
                  setEvidence((rows) => rows.filter((row) => row.id !== id));
                } else if (citationFlight.current === token) {
                  citationFlight.current = null;
                  setCitationReading(false);
                }
              }}
              onUnavailable={(id, reason) => {
                if (!current()) return;
                setEvidence((rows) => rows.filter((row) => row.id !== id));
                if (reason === "expired") {
                  expiry?.report("insights", [id]);
                  invalidateSummaries();
                } else if (reason === "removed") {
                  removedIds.current.add(id);
                  invalidateSummaries();
                  expiry?.reportRemoved("insights", [id]);
                }
                if (
                  refsFor(view.current.detail, view.current.editor).some(
                    (ref) => ref.evidenceId === id,
                  )
                ) {
                  purge(reason === "removed", reason === "expired");
                  setNotice(
                    reason === "expired"
                      ? "A cited source expired. Its content is unavailable."
                      : "A cited source is unavailable. Reload insights.",
                  );
                }
              }}
              onSelect={(row) => {
                if (
                  !current(true) ||
                  !view.current.editor ||
                  (view.current.editor.sources.length >= 100 &&
                    !view.current.editor.sources.some(
                      (ref) => ref.evidenceId === row.id,
                    )) ||
                  !displayReady ||
                  !privacyRef.current ||
                  busyRef.current ||
                  pending ||
                  removedIds.current.has(row.id) ||
                  row.current_revision <
                    (knownCitationRevisions.current.get(row.id) ?? 0) ||
                  expiry?.has(row.id)
                )
                  return;
                setEvidence((rows) => [
                  ...rows.filter((item) => item.id !== row.id),
                  row,
                ]);
                setEditor((draft) =>
                  !draft ||
                  (draft.sources.length >= 100 &&
                    !draft.sources.some((ref) => ref.evidenceId === row.id))
                    ? draft
                    : {
                        ...draft,
                        sources: draft.sources.some(
                          (ref) => ref.evidenceId === row.id,
                        )
                          ? draft.sources.map((ref) =>
                              ref.evidenceId === row.id
                                ? {
                                    evidenceId: row.id,
                                    revision: row.current_revision,
                                  }
                                : ref,
                            )
                          : [
                              ...draft.sources,
                              {
                                evidenceId: row.id,
                                revision: row.current_revision,
                              },
                            ],
                      },
                );
              }}
            />
            <p>{editor.sources.length} of 100 citations selected.</p>
            <fieldset disabled={locked || !privacy}>
              <legend>
                {trendsSupported
                  ? "Select exact evidence revisions"
                  : "Select exact customer evidence revisions"}
              </legend>
              {editor.sources
                .filter(
                  (ref) =>
                    !evidence.some(
                      (row) =>
                        row.id === ref.evidenceId &&
                        row.current_revision === ref.revision,
                    ),
                )
                .map((ref) => (
                  <p key={ref.evidenceId}>
                    Citation {ref.evidenceId} · Revision {ref.revision}{" "}
                    unavailable or changed.{" "}
                    <Button
                      type="button"
                      onClick={() =>
                        setEditor({
                          ...editor,
                          sources: editor.sources.filter(
                            (item) => item !== ref,
                          ),
                        })
                      }
                    >
                      Remove unavailable citation
                    </Button>
                  </p>
                ))}
              {evidence.map((row) => {
                const checked = editor.sources.some(
                  (ref) =>
                    ref.evidenceId === row.id &&
                    ref.revision === row.current_revision,
                );
                return (
                  <label key={row.id}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={
                        (!checked && !manualTrendCitationReady(row)) ||
                        (!checked &&
                          editor.sources.length >= 100 &&
                          !editor.sources.some(
                            (ref) => ref.evidenceId === row.id,
                          ))
                      }
                      onChange={() => {
                        if (!checked && !manualTrendCitationReady(row)) return;
                        setEditor({
                          ...editor,
                          sources: checked
                            ? editor.sources.filter(
                                (ref) => ref.evidenceId !== row.id,
                              )
                            : editor.sources.length >= 100 &&
                                !editor.sources.some(
                                  (ref) => ref.evidenceId === row.id,
                                )
                              ? editor.sources
                              : [
                                  ...editor.sources.filter(
                                    (ref) => ref.evidenceId !== row.id,
                                  ),
                                  {
                                    evidenceId: row.id,
                                    revision: row.current_revision,
                                  },
                                ],
                        });
                      }}
                    />
                    {row.excerpt} · Revision {row.current_revision} ·{" "}
                    {row.origin === "manual"
                      ? "Unverified manual evidence"
                      : "Unverified provider source"}
                    {row.kind === "trend_source" && row.origin === "manual" && (
                      <small>
                        Observation window {row.windowStart ?? "unknown"} –{" "}
                        {row.windowEnd ?? "unknown"}. Limitations{" "}
                        {row.limitations ?? "not recorded"}.
                        {!manualTrendCitationReady(row) &&
                          " Correct these details in Evidence before citing this manual trend."}
                      </small>
                    )}
                  </label>
                );
              })}
            </fieldset>
            <Button
              type="submit"
              disabled={
                locked ||
                !privacy ||
                !editor.title.trim() ||
                !editor.body.trim() ||
                !validSources(editor.sources)
              }
            >
              Save insight
            </Button>
          </form>
        )}
      {displayReady && !readOnly && confirm && detail && !editor && (
        <section aria-label={`Confirm ${confirm}`}>
          <p>
            {confirm === "accept"
              ? "Accept this exact insight version and its recorded citations?"
              : "Archive this insight? Downstream references may become unavailable."}
          </p>
          <Button
            disabled={locked}
            onClick={() =>
              void execute({
                path: `${insights}/${encodeURIComponent(detail.id)}`,
                method: "PATCH",
                body: JSON.stringify({
                  action: confirm,
                  expectedVersion: detail.version,
                }),
                key: crypto.randomUUID(),
                requiresTrendSupport:
                  confirm === "accept" &&
                  (detail.kind === "trend" ||
                    hasObservationDetails(observationDraft(detail)) ||
                    citesTrend(
                      selectedSources.map((source) => source.evidenceId),
                    )),
                sourceIds: selectedSources.map((source) => source.evidenceId),
                notice:
                  confirm === "accept"
                    ? "Insight accepted."
                    : "Insight archived.",
              })
            }
          >
            {confirm === "accept" ? "Confirm acceptance" : "Confirm archive"}
          </Button>
        </section>
      )}
      {conflicted && (
        <p>
          The record or its citations changed, or this command was rejected.
          Close and reload before another change.
        </p>
      )}
      {pending && !busy && (
        <p>
          {readOnly
            ? "The outcome is uncertain. Restore signed history before retrying the exact command."
            : "The outcome is uncertain. Retry the exact command before another change."}{" "}
          <Button
            disabled={
              !displayReady ||
              readOnly ||
              loading ||
              ((!privacy ||
                ((pending.requiresTrendSupport ||
                  citesTrend(pending.sourceIds ?? [])) &&
                  !trendsSupported)) &&
                JSON.parse(pending.body).action !== "archive")
            }
            onClick={() => void execute(pending)}
          >
            Retry exact command
          </Button>
        </p>
      )}
      {displayReady && closeReview && (
        <section
          aria-label={
            editor?.kind === "trend"
              ? "Review trend insight dismissal"
              : "Review customer insight dismissal"
          }
        >
          <p>Closing discards unsaved insight edits.</p>
          <Button
            disabled={busy || !!pending}
            onClick={() => {
              setDetail(null);
              setRecoveryId(null);
              setEditor(null);
              setEvidence([]);
              setConfirm(null);
              setConflicted(false);
              setError("");
              setCloseReview(false);
            }}
          >
            {editor?.kind === "trend"
              ? "Discard trend insight edits"
              : "Discard customer insight edits"}
          </Button>
          <Button onClick={() => setCloseReview(false)}>
            {editor?.kind === "trend"
              ? "Keep editing trend insight"
              : "Keep editing customer insight"}
          </Button>
        </section>
      )}
      {displayReady && !loading && (detail || editor || confirm) && (
        <Button
          disabled={busy || !!pending}
          onClick={() => {
            if (
              editor &&
              (editor.kind === "trend" || editor.detailsEnabled) &&
              (detail
                ? JSON.stringify(editor) !==
                  JSON.stringify({
                    kind: editor.kind,
                    detailsEnabled: editor.detailsEnabled,
                    ...observationDraft(detail),
                    title: detail.title,
                    body: detail.body,
                    sources: refsFor(detail, null),
                  })
                : !!(
                    editor.title ||
                    editor.body ||
                    editor.sources.length ||
                    hasObservationDetails(editor)
                  ))
            ) {
              setCloseReview(true);
              return;
            }
            setDetail(null);
            setRecoveryId(null);
            setEditor(null);
            setEvidence([]);
            setConfirm(null);
            setConflicted(false);
            setError("");
          }}
        >
          Close insight
        </Button>
      )}
    </section>
  );
}
