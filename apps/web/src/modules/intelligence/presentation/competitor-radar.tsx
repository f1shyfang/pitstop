"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Empty } from "@/components/fastlane/ui";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { ApiError, useWorkspaceApi } from "@/lib/client/api-fetch";

type Competitor = {
  id: string;
  name: string;
  metaPageId: string | null;
  version: number;
};
type Job = {
  id: string;
  state: string;
  cancelRequested: boolean;
  unknownCount: number;
  plannedCount: number;
  completedCount: number;
};
type Newest = {
  id: string;
  state: string;
  reason: string | null;
  finishedAt: string | null;
  cancelRequested: boolean;
  unresolved: boolean;
  unknownCount: number;
};
type Observation = {
  id: string;
  competitor_id: string;
  target_version: number;
  current_target_version: number;
  captured_revision: number;
  excerpt: string;
  reference_url: string | null;
  captured_at: string;
  observed_at: string | null;
  stale: boolean;
};
type Radar = {
  generation: number;
  status: string;
  activeCompetitorCount: number;
  newestRefresh: Newest | null;
  lastSuccessfulAt: string | null;
  observations: Observation[];
  resultJobId: string | null;
  resultState: "partial" | "succeeded" | null;
  resultCancelled?: boolean;
  deliveredCount: number;
  unavailableCount: number;
  page: number;
  pageCount: number;
  openRefreshes: Job[];
};
type RadarSnapshot = Radar & { staleCount: number };
type ResearchReceipt = {
  id: string;
  type?: string;
  state?: string;
  billing_state?: string;
  finished_at?: string | null;
  cancelRequested?: boolean;
};
type Command = {
  kind: "start" | "cancel";
  path: string;
  body: string;
  key: string;
  jobId?: string;
  targets?: Array<{ name: string; version: number }>;
  error: string;
  busy: boolean;
};
type Capability = { available: boolean; unavailableReasons: string[] };
const base = "/api/intelligence/workspaces/:workspaceId",
  radarPath = `${base}/radar`,
  jobsPath = `${base}/research-jobs`;
const uuid = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
    value,
  );
const mapped = (row: Competitor) =>
  uuid(row.id) &&
  Number.isInteger(row.version) &&
  row.version > 0 &&
  typeof row.metaPageId === "string" &&
  /^\d{1,32}$/u.test(row.metaPageId);
const terminal = (state: string) =>
  ["succeeded", "partial", "failed", "cancelled"].includes(state);
function settledReceipt(
  receipt: ResearchReceipt,
  id: string,
): receipt is ResearchReceipt & { state: string } {
  return Boolean(
    receipt &&
      receipt.id === id &&
      receipt.type === "competitor_ads" &&
      receipt.state &&
      terminal(receipt.state) &&
      receipt.billing_state === "settled" &&
      typeof receipt.finished_at === "string" &&
      time(receipt.finished_at),
  );
}
const rank = (state: string) =>
  terminal(state) ? 3 : state === "running" ? 2 : state === "queued" ? 1 : 0;
const message = (cause: unknown) =>
  cause instanceof Error
    ? cause.message
    : "Radar is unavailable. Reload to retry.";
function link(value: string | null) {
  try {
    if (!value) return null;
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
function time(value: string | null) {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}
const notes: Record<string, { title: string; description: string }> = {
  no_competitors: {
    title: "Add a competitor to use Radar",
    description:
      "Save a Meta Page ID for each competitor you plan to research.",
  },
  never_researched: {
    title: "Research has not started",
    description:
      "Choose mapped competitors and confirm one Pilot research unit.",
  },
  configuration_unavailable: {
    title: "Research is unavailable",
    description:
      "Reload readiness after the listed requirements are available.",
  },
  queued: {
    title: "Research is queued",
    description: "No findings have been confirmed yet.",
  },
  running: {
    title: "Research is running",
    description:
      "Completed findings can appear while other outcomes remain open.",
  },
  failed: {
    title: "Research failed",
    description: "Reload the current status before starting another request.",
  },
  cancelled: {
    title: "Research was cancelled",
    description: "Reload the current status before starting another request.",
  },
  cancellation_requested: {
    title: "Cancellation requested",
    description:
      "Unsent requests can be cancelled. Unknown outcomes keep the unit held.",
  },
  outcome_unknown: {
    title: "Provider outcome is unknown",
    description:
      "The research unit remains held until every outcome is resolved.",
  },
  results_unavailable: {
    title: "Findings are unavailable",
    description: "Changed, redacted or expired evidence is withheld.",
  },
  partial: {
    title: "Research returned partial results",
    description:
      "Available findings are shown with their exact captured revisions.",
  },
};

export function CompetitorRadarClient({
  notify,
}: {
  notify: (message: string) => void;
}) {
  const workspace = useWorkspace();
  if (
    workspace.status !== "ready" ||
    !workspace.actor ||
    !workspace.selectedWorkspace
  )
    return (
      <section className="surface section-space">
        <h2>Competitor Radar</h2>
        <p>Choose an available workspace to view Radar.</p>
      </section>
    );
  return (
    <CompetitorRadar
      key={[
        workspace.actor.id,
        workspace.selectedWorkspace.id,
        workspace.generation,
        workspace.selectedWorkspace.role,
      ].join("\u0000")}
      notify={notify}
    />
  );
}
function CompetitorRadar({ notify }: { notify: (message: string) => void }) {
  const workspace = useWorkspace(),
    { request } = useWorkspaceApi();
  const requestRef = useRef(request);
  requestRef.current = request;
  const liveWorkspace = useRef(workspace.current);
  liveWorkspace.current = workspace.current;
  const actorId = workspace.actor?.id,
    workspaceId = workspace.selectedWorkspace?.id,
    generation = workspace.generation,
    role = workspace.selectedWorkspace?.role,
    owner = role === "owner";
  const alive = useRef(true),
    radarSequence = useRef(0),
    inputSequence = useRef(0),
    minimumGeneration = useRef(0),
    commands = useRef<Command[]>([]),
    busy = useRef(new Set<Command>()),
    snapshotRef = useRef<RadarSnapshot | null>(null),
    targetsRef = useRef<Competitor[]>([]),
    selectedRef = useRef<string[]>([]),
    confirmedRef = useRef(false);
  const radarReading = useRef(0);
  const trustedRadar = useRef(false);
  const acceptedStart = useRef<string | null>(null);
  const completeTargets = useRef<Set<string> | null>(null);
  const [radarTrusted, setRadarTrusted] = useState(false);
  const invalidateRadar = useCallback(() => {
    trustedRadar.current = false;
    setRadarTrusted(false);
  }, []);
  const radarController = useRef<AbortController | null>(null);
  const knownTargets = useRef(
    new Map<string, { version: number; active: boolean }>(),
  );
  const observed = useRef(
    new Map<
      string,
      {
        state: string;
        cancelRequested: boolean;
        resolved: boolean;
        completedCount: number;
        unknownCount: number;
      }
    >(),
  );
  const [snapshot, setSnapshot] = useState<RadarSnapshot | null>(null),
    [openJobs, setOpenJobs] = useState<Job[]>([]),
    [competitors, setCompetitors] = useState<Competitor[]>([]),
    [selected, setSelected] = useState<string[]>([]),
    [confirmed, setConfirmed] = useState(false),
    [capability, setCapability] = useState<Capability | null>(null),
    [capabilityError, setCapabilityError] = useState(""),
    [targetError, setTargetError] = useState(""),
    [radarError, setRadarError] = useState(""),
    [writeError, setWriteError] = useState(""),
    [notice, setNotice] = useState(""),
    [loading, setLoading] = useState(true),
    [targetsLoaded, setTargetsLoaded] = useState(false),
    [pending, setPending] = useState<Command[]>([]),
    [firstPageRequired, setFirstPageRequired] = useState(false),
    [findingsInvalidated, setFindingsInvalidated] = useState(false);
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
  const keep = useCallback((next: Command[]) => {
    commands.current = next;
    setPending([...next]);
  }, []);
  const reconcileCancellations = useCallback(() => {
    const outstanding = commands.current.filter((command) => {
      if (command.kind !== "cancel" || !command.jobId) return true;
      const known = observed.current.get(command.jobId);
      return !known?.resolved && !known?.cancelRequested;
    });
    if (outstanding.length !== commands.current.length) keep(outstanding);
  }, [keep]);
  const recordCompletion = useCallback(
    (receipt: ResearchReceipt & { state: string }) => {
      const previous = observed.current.get(receipt.id);
      observed.current.set(receipt.id, {
        state:
          previous && terminal(previous.state) ? previous.state : receipt.state,
        cancelRequested: Boolean(
          previous?.cancelRequested || receipt.cancelRequested,
        ),
        resolved: true,
        completedCount: previous?.completedCount ?? 0,
        unknownCount: 0,
      });
      setOpenJobs((rows) => rows.filter((row) => row.id !== receipt.id));
      reconcileCancellations();
    },
    [reconcileCancellations],
  );
  const clearSelection = useCallback(() => {
    selectedRef.current = [];
    confirmedRef.current = false;
    setSelected([]);
    setConfirmed(false);
  }, []);
  const clearFindings = useCallback(() => {
    setSnapshot((value) => (value ? { ...value, observations: [] } : null));
    snapshotRef.current = snapshotRef.current
      ? { ...snapshotRef.current, observations: [] }
      : null;
  }, []);
  const denied = useCallback(() => {
    radarSequence.current++;
    radarController.current?.abort();
    radarReading.current = 0;
    inputSequence.current++;
    snapshotRef.current = null;
    invalidateRadar();
    acceptedStart.current = null;
    completeTargets.current = null;
    targetsRef.current = [];
    setSnapshot(null);
    setOpenJobs([]);
    setCompetitors([]);
    setCapability(null);
    setTargetsLoaded(false);
    setLoading(false);
    setNotice("");
    commands.current = [];
    setPending([]);
    clearSelection();
  }, [clearSelection, invalidateRadar]);
  const currentTarget = useCallback((item: Observation) => {
    const known = knownTargets.current.get(item.competitor_id);
    return (
      (!completeTargets.current ||
        completeTargets.current.has(item.competitor_id)) &&
      (!known ||
        (known.active && known.version === item.current_target_version))
    );
  }, []);
  const selectableTarget = useCallback((row: Competitor) => {
    const known = knownTargets.current.get(row.id);
    return (
      mapped(row) && (!known || (known.active && known.version === row.version))
    );
  }, []);
  const readInputs = useCallback(() => {
    if (!current()) return;
    const attempt = ++inputSequence.current,
      live = () => current() && attempt === inputSequence.current;
    setCapability(null);
    setCapabilityError("");
    setTargetError("");
    setTargetsLoaded(false);
    targetsRef.current = [];
    setCompetitors([]);
    clearSelection();
    void requestRef
      .current<Competitor[]>(`${base}/competitors`, {
        method: "GET",
        cache: "no-store",
      })
      .then((rows) => {
        if (!live()) return;
        if (!Array.isArray(rows)) throw Error("Competitors could not be read.");
        const present = new Set(rows.map((row) => row.id));
        completeTargets.current = present;
        for (const [id, known] of knownTargets.current) {
          if (!present.has(id))
            knownTargets.current.set(id, { ...known, active: false });
        }
        for (const row of rows) {
          if (
            !uuid(row.id) ||
            !Number.isInteger(row.version) ||
            row.version < 1
          )
            continue;
          const known = knownTargets.current.get(row.id);
          if (
            !known ||
            row.version > known.version ||
            (row.version === known.version && known.active)
          ) {
            knownTargets.current.set(row.id, {
              version: row.version,
              active: true,
            });
          }
        }
        const previous = snapshotRef.current;
        if (previous?.observations.some((item) => !currentTarget(item))) {
          const observations = previous.observations.filter(currentTarget);
          const next = {
            ...previous,
            staleCount:
              previous.staleCount +
              (previous.observations.length - observations.length),
            observations,
          };
          snapshotRef.current = next;
          setSnapshot(next);
          setFindingsInvalidated(true);
          setRadarError(
            "Competitor details changed. Reload Radar for current findings.",
          );
        }
        targetsRef.current = rows;
        setCompetitors(rows);
        setTargetsLoaded(true);
      })
      .catch((cause) => {
        if (!live()) return;
        if (cause instanceof ApiError && [401, 403, 404].includes(cause.status))
          denied();
        setTargetError(message(cause));
      });
    void requestRef
      .current<{ research?: { competitorAds?: Capability } }>(
        `${base}/capabilities`,
        { method: "GET", cache: "no-store" },
      )
      .then((value) => {
        if (live())
          setCapability(
            value.research?.competitorAds ?? {
              available: false,
              unavailableReasons: ["pilot_research_unavailable"],
            },
          );
      })
      .catch((cause) => {
        if (!live()) return;
        if (cause instanceof ApiError && [401, 403, 404].includes(cause.status))
          denied();
        setCapabilityError(message(cause));
      });
  }, [clearSelection, current, currentTarget, denied]);
  const readRadar = useCallback(
    async (page = 1, boundJobId?: string, poll = false) => {
      if (!current() || (poll && radarReading.current !== 0)) return;
      invalidateRadar();
      if (page > 1 && !uuid(boundJobId)) {
        setRadarError("Reload the first page before continuing.");
        setFirstPageRequired(true);
        clearFindings();
        return;
      }
      const attempt = ++radarSequence.current,
        live = () => current() && attempt === radarSequence.current;
      radarController.current?.abort();
      const controller = new AbortController();
      radarController.current = controller;
      radarReading.current = attempt;
      setLoading(true);
      setRadarError("");
      setFirstPageRequired(false);
      setFindingsInvalidated(false);
      clearFindings();
      const path =
        page > 1
          ? `${radarPath}?jobId=${encodeURIComponent(boundJobId ?? "")}&page=${page}`
          : radarPath;
      try {
        let value = await requestRef.current<Radar>(path, {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
        });
        if (!live()) return;
        const validatePage = (pageValue: Radar) => {
          if (
            !pageValue ||
            !Number.isInteger(pageValue.generation) ||
            !Array.isArray(pageValue.observations) ||
            !Array.isArray(pageValue.openRefreshes) ||
            !Number.isInteger(pageValue.page) ||
            pageValue.page !== page ||
            !Number.isInteger(pageValue.pageCount) ||
            pageValue.pageCount < 1 ||
            (page > 1 && pageValue.resultJobId !== boundJobId)
          )
            throw Error(
              "Radar returned an invalid result page. Reload the first page.",
            );
          if (pageValue.generation < minimumGeneration.current)
            throw Error(
              "Radar returned an older workspace snapshot. Reload to retry.",
            );
          minimumGeneration.current = pageValue.generation;
        };
        validatePage(value);
        const acceptedId = acceptedStart.current;
        if (
          acceptedId &&
          value.newestRefresh?.id !== acceptedId &&
          value.resultJobId !== acceptedId &&
          !value.openRefreshes.some((job) => job.id === acceptedId)
        ) {
          if (!uuid(acceptedId))
            throw Error(
              "The accepted research is awaiting resolution. Reload Radar.",
            );
          const receipt = await requestRef.current<ResearchReceipt>(
            `${jobsPath}/${encodeURIComponent(acceptedId)}`,
            {
              method: "GET",
              cache: "no-store",
              signal: controller.signal,
            },
          );
          if (!live() || acceptedStart.current !== acceptedId) return;
          if (!settledReceipt(receipt, acceptedId))
            throw Error(
              "The accepted research is awaiting resolution. Reload Radar.",
            );
          recordCompletion(receipt);
          // The exact receipt settles only this command. Reconfirm the current
          // Radar page before allowing a new command or displaying findings.
          value = await requestRef.current<Radar>(path, {
            method: "GET",
            cache: "no-store",
            signal: controller.signal,
          });
          if (!live() || acceptedStart.current !== acceptedId) return;
          validatePage(value);
          if (
            !value.newestRefresh ||
            !uuid(value.newestRefresh.id) ||
            value.status === "never_researched"
          )
            throw Error(
              "The accepted research is awaiting current status. Reload Radar.",
            );
        }
        for (const item of value.observations) {
          if (
            !uuid(item.competitor_id) ||
            item.stale !== false ||
            !Number.isInteger(item.current_target_version) ||
            item.current_target_version < 1 ||
            item.target_version !== item.current_target_version
          )
            continue;
          if (
            completeTargets.current &&
            !completeTargets.current.has(item.competitor_id)
          )
            continue;
          const known = knownTargets.current.get(item.competitor_id);
          if (!known || item.current_target_version > known.version) {
            knownTargets.current.set(item.competitor_id, {
              version: item.current_target_version,
              active: true,
            });
          }
        }
        let advanced = false;
        const observe = (
          job: {
            id: string;
            state: string;
            cancelRequested: boolean;
            unknownCount: number;
            completedCount?: number;
          },
          resolved = false,
        ) => {
          const previous = observed.current.get(job.id),
            state =
              previous && rank(previous.state) > rank(job.state)
                ? previous.state
                : previous && terminal(previous.state)
                  ? previous.state
                  : job.state;
          const completedCount = Math.max(
              previous?.completedCount ?? 0,
              job.completedCount ?? 0,
            ),
            completeAdvanced =
              job.completedCount !== undefined &&
              job.completedCount > (previous?.completedCount ?? 0);
          const done = Boolean(previous?.resolved || resolved),
            unknownCount = done
              ? 0
              : completeAdvanced
                ? job.unknownCount
                : Math.max(previous?.unknownCount ?? 0, job.unknownCount);
          const next = {
            state,
            cancelRequested: Boolean(
              previous?.cancelRequested || job.cancelRequested,
            ),
            resolved: done,
            completedCount,
            unknownCount,
          };
          if (
            state !== job.state ||
            next.cancelRequested !== job.cancelRequested ||
            (job.completedCount !== undefined &&
              completedCount !== job.completedCount) ||
            unknownCount !== job.unknownCount
          )
            advanced = true;
          observed.current.set(job.id, next);
          return next;
        };
        const jobs = value.openRefreshes.map((job) => ({
          ...job,
          ...observe(job),
        }));
        const newest = value.newestRefresh
          ? (() => {
              const status = observe(
                value.newestRefresh,
                !value.newestRefresh.unresolved,
              );
              return {
                ...value.newestRefresh,
                state: status.state,
                cancelRequested: status.cancelRequested,
                unresolved: !status.resolved,
                unknownCount: status.unknownCount,
              };
            })()
          : null;
        // The result family can finish behind a more recent open job. Only
        // settled results are projected, including pre-cancellation deliveries.
        const resultId = value.resultJobId;
        if (
          !advanced &&
          uuid(resultId) &&
          value.newestRefresh?.id !== resultId &&
          !value.openRefreshes.some((job) => job.id === resultId) &&
          (value.resultState === "succeeded" || value.resultState === "partial")
        ) {
          const previous = observed.current.get(resultId);
          observe(
            {
              id: resultId,
              state: value.resultCancelled ? "cancelled" : value.resultState,
              cancelRequested: Boolean(
                value.resultCancelled || previous?.cancelRequested,
              ),
              unknownCount: 0,
            },
            true,
          );
        }
        const open = jobs.filter(
          (job) => !observed.current.get(job.id)?.resolved,
        );
        const status =
          newest?.cancelRequested &&
          newest.unresolved &&
          value.status !== "outcome_unknown"
            ? "cancellation_requested"
            : advanced
              ? "results_unavailable"
              : value.status;
        const next = {
          ...value,
          status,
          newestRefresh: newest,
          openRefreshes: open,
          staleCount: value.observations.filter(
            (item) =>
              item.stale ||
              item.target_version !== item.current_target_version ||
              !currentTarget(item),
          ).length,
          observations: advanced
            ? []
            : value.observations.filter(
                (item) =>
                  item.stale === false &&
                  item.target_version === item.current_target_version &&
                  Number.isInteger(item.captured_revision) &&
                  item.captured_revision > 0 &&
                  currentTarget(item),
              ),
        };
        if (value.observations.some((item) => !currentTarget(item))) {
          setFindingsInvalidated(true);
          setRadarError(
            "Competitor details changed. Reload Radar for current findings.",
          );
        }
        snapshotRef.current = next;
        setSnapshot(next);
        setOpenJobs(open);
        reconcileCancellations();
        if (!advanced) {
          acceptedStart.current = null;
          trustedRadar.current = true;
          setRadarTrusted(true);
        }
        if (advanced)
          setRadarError(
            "Research status advanced. Reload Radar for current findings.",
          );
      } catch (cause) {
        if (!live() || (cause instanceof Error && cause.name === "AbortError"))
          return;
        clearFindings();
        if (cause instanceof ApiError && [401, 403, 404].includes(cause.status))
          denied();
        if ((cause instanceof ApiError && cause.status === 409) || page > 1)
          setFirstPageRequired(true);
        setRadarError(
          cause instanceof ApiError && cause.status === 409
            ? "Results changed. Reload the first page."
            : message(cause),
        );
      } finally {
        if (radarReading.current === attempt) radarReading.current = 0;
        if (live()) setLoading(false);
      }
    },
    [
      clearFindings,
      current,
      currentTarget,
      denied,
      invalidateRadar,
      reconcileCancellations,
      recordCompletion,
    ],
  );
  const reload = useCallback(() => {
    readInputs();
    void readRadar();
  }, [readInputs, readRadar]);
  useEffect(() => {
    alive.current = true;
    reload();
    return () => {
      alive.current = false;
      radarController.current?.abort();
      radarReading.current = 0;
      radarSequence.current++;
      inputSequence.current++;
    };
  }, [reload]);
  useEffect(() => {
    const changed = () => {
      clearFindings();
      reload();
    };
    const timer = window.setInterval(() => {
      const value = snapshotRef.current;
      void readRadar(value?.page ?? 1, value?.resultJobId ?? undefined, true);
    }, 30_000);
    window.addEventListener("intelligence:competitors-changed", changed);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("intelligence:competitors-changed", changed);
    };
  }, [clearFindings, readRadar, reload]);
  const activeJobId = snapshot?.newestRefresh?.id,
    activeState = snapshot?.newestRefresh?.state;
  useEffect(() => {
    if (!activeJobId || !["queued", "running"].includes(activeState ?? ""))
      return;
    const started = Date.now();
    const timer = window.setInterval(() => {
      if (Date.now() - started >= 30_000) {
        window.clearInterval(timer);
        return;
      }
      const value = snapshotRef.current;
      void readRadar(value?.page ?? 1, value?.resultJobId ?? undefined, true);
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [activeJobId, activeState, readRadar]);
  async function submit(command: Command) {
    if (
      !current(true) ||
      busy.current.has(command) ||
      !commands.current.includes(command)
    )
      return;
    busy.current.add(command);
    command.busy = true;
    command.error = "";
    setPending([...commands.current]);
    setWriteError("");
    setNotice("");
    try {
      const result = await requestRef.current<ResearchReceipt>(command.path, {
        method: "POST",
        body: command.body,
        headers: { "Idempotency-Key": command.key },
      });
      if (!current(true) || !commands.current.includes(command)) return;
      if (
        !uuid(result?.id) ||
        (result.type !== undefined && result.type !== "competitor_ads") ||
        (command.kind === "cancel" && result.id !== command.jobId)
      )
        throw Error(
          "The response did not match this research request. Reload Radar.",
        );
      invalidateRadar();
      if (command.kind === "start") acceptedStart.current = result.id;
      keep(commands.current.filter((item) => item !== command));
      if (command.kind === "start") clearSelection();
      const completed = settledReceipt(result, command.jobId ?? result.id);
      if (completed) {
        recordCompletion(result);
      } else if (
        command.kind === "cancel" &&
        command.jobId &&
        result.cancelRequested === true
      ) {
        const previous = observed.current.get(command.jobId);
        observed.current.set(command.jobId, {
          state: previous?.state ?? result.state ?? "queued",
          cancelRequested: true,
          resolved: previous?.resolved ?? false,
          completedCount: previous?.completedCount ?? 0,
          unknownCount: previous?.unknownCount ?? 0,
        });
        setOpenJobs((rows) =>
          rows.map((job) =>
            job.id === command.jobId ? { ...job, cancelRequested: true } : job,
          ),
        );
      }
      const text =
        command.kind === "start"
          ? "Research request accepted."
          : completed
            ? result.state === "cancelled"
              ? "Research cancelled."
              : "Research already finished."
            : result.cancelRequested
              ? "Cancellation requested."
              : "Reload Radar to confirm the research status.";
      setNotice(text);
      notify(text);
      await readRadar();
      readInputs();
    } catch (cause) {
      if (!current() || !commands.current.includes(command)) return;
      command.error = message(cause);
      setWriteError(message(cause));
      if (
        cause instanceof ApiError &&
        cause.status >= 400 &&
        cause.status < 500
      ) {
        keep(commands.current.filter((item) => item !== command));
        clearSelection();
        if ([401, 403, 404].includes(cause.status)) {
          denied();
          return;
        }
        if (cause.status === 409)
          setWriteError(
            `${message(cause)} Reload Radar to review the current competitors and research status.`,
          );
      } else setPending([...commands.current]);
      void readRadar();
      readInputs();
    } finally {
      busy.current.delete(command);
      command.busy = false;
      if (current()) setPending([...commands.current]);
    }
  }
  function start() {
    if (
      !current(true) ||
      !trustedRadar.current ||
      capability?.available !== true ||
      !targetsLoaded ||
      snapshotRef.current?.openRefreshes.length ||
      openJobs.length ||
      commands.current.some((item) => item.kind === "start") ||
      !confirmedRef.current
    )
      return;
    const chosen = targetsRef.current
      .filter((item) => selectedRef.current.includes(item.id))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (
      chosen.length < 1 ||
      chosen.length > 10 ||
      chosen.length !== selectedRef.current.length ||
      chosen.some((item) => !selectableTarget(item))
    )
      return;
    const command: Command = {
      kind: "start",
      path: jobsPath,
      body: JSON.stringify({
        type: "competitor_ads",
        competitorIds: chosen.map((item) => item.id),
        expectedVersions: Object.fromEntries(
          chosen.map((item) => [item.id, item.version]),
        ),
      }),
      key: crypto.randomUUID(),
      targets: chosen.map(({ name, version }) => ({ name, version })),
      error: "",
      busy: false,
    };
    keep([...commands.current, command]);
    void submit(command);
  }
  function cancel(job: Job) {
    if (
      !current(true) ||
      !uuid(job.id) ||
      job.cancelRequested ||
      observed.current.get(job.id)?.cancelRequested ||
      observed.current.get(job.id)?.resolved ||
      commands.current.some((item) => item.jobId === job.id)
    )
      return;
    const command: Command = {
      kind: "cancel",
      path: `${jobsPath}/${encodeURIComponent(job.id)}`,
      jobId: job.id,
      body: JSON.stringify({ action: "cancel" }),
      key: crypto.randomUUID(),
      error: "",
      busy: false,
    };
    keep([...commands.current, command]);
    void submit(command);
  }
  const pendingStart = pending.some((item) => item.kind === "start"),
    canStart =
      owner &&
      radarTrusted &&
      capability?.available === true &&
      targetsLoaded &&
      selected.length > 0 &&
      selected.length <= 10 &&
      selected.every((id) =>
        competitors.some((row) => row.id === id && selectableTarget(row)),
      ) &&
      confirmed &&
      !pendingStart &&
      !openJobs.length;
  const previous = Boolean(
    snapshot?.resultJobId &&
      ((snapshot.newestRefresh &&
        snapshot.newestRefresh.id !== snapshot.resultJobId) ||
        snapshot.status.endsWith("_previous_results")),
  );
  const refreshStatus =
    snapshot?.status === "failed_previous_results"
      ? "The latest refresh failed"
      : snapshot?.status === "cancelled_previous_results"
        ? "The latest refresh was cancelled"
        : null;
  const empty = !radarTrusted
    ? null
    : snapshot &&
        snapshot.status === "zero_results" &&
        snapshot.resultState === "succeeded" &&
        snapshot.deliveredCount === 0 &&
        !snapshot.newestRefresh?.unresolved
      ? {
          title: "No ads returned",
          description:
            "The completed research returned zero available observations.",
        }
      : findingsInvalidated
        ? notes.results_unavailable
        : snapshot &&
            (refreshStatus ||
              snapshot.unavailableCount > 0 ||
              snapshot.staleCount > 0) &&
            !snapshot.observations.length
          ? notes.results_unavailable
          : notes[snapshot?.status ?? ""];
  return (
    <section className="surface section-space">
      <div className="split-heading">
        <h2>Competitor Radar</h2>
        <Button onClick={reload}>Reload Radar</Button>
      </div>
      {radarError && <p role="alert">{radarError}</p>}
      {loading && <p role="status">Loading Radar…</p>}
      {radarTrusted && snapshot && (
        <p>
          {snapshot.activeCompetitorCount} active competitors ·{" "}
          {refreshStatus ? (
            <span>{refreshStatus}</span>
          ) : (
            snapshot.status.replaceAll("_", " ")
          )}
        </p>
      )}
      {radarTrusted &&
        snapshot?.lastSuccessfulAt &&
        time(snapshot.lastSuccessfulAt) && (
          <p className="muted">
            Last successful result{" "}
            <time dateTime={snapshot.lastSuccessfulAt}>
              {time(snapshot.lastSuccessfulAt)}
            </time>
          </p>
        )}
      {notice && <p role="status">{notice}</p>}
      {writeError && <p role="alert">{writeError}</p>}
      {targetError && <p role="alert">{targetError}</p>}
      {owner && (
        <div className="field-list">
          <h3>Choose competitors</h3>
          <p className="muted">Select up to 10 mapped competitors.</p>
          {!targetsLoaded && !targetError && <p>Loading competitors…</p>}
          {competitors.map((item) => (
            <label className="checkbox-row" key={item.id}>
              <input
                type="checkbox"
                aria-label={`Select ${item.name}`}
                checked={selected.includes(item.id)}
                disabled={
                  !selectableTarget(item) ||
                  pendingStart ||
                  !targetsLoaded ||
                  (selected.length >= 10 && !selected.includes(item.id))
                }
                onChange={(event) => {
                  if (
                    !current(true) ||
                    commands.current.some((value) => value.kind === "start")
                  )
                    return;
                  const next = event.target.checked
                    ? [...selectedRef.current, item.id]
                    : selectedRef.current.filter((id) => id !== item.id);
                  if (next.length > 10) return;
                  selectedRef.current = next;
                  setSelected(next);
                  confirmedRef.current = false;
                  setConfirmed(false);
                }}
              />
              {item.name} · version {item.version}
              {!selectableTarget(item) && (
                <span className="muted">
                  {mapped(item)
                    ? " · Reload current competitor details"
                    : " · Save a Meta Page ID before researching"}
                </span>
              )}
            </label>
          ))}
          <label className="checkbox-row">
            <input
              type="checkbox"
              aria-label="Use 1 Pilot research unit"
              checked={confirmed}
              disabled={pendingStart || !selected.length}
              onChange={(event) => {
                if (
                  !current(true) ||
                  commands.current.some((value) => value.kind === "start")
                )
                  return;
                confirmedRef.current = event.target.checked;
                setConfirmed(event.target.checked);
              }}
            />
            Use 1 Pilot research unit
          </label>
          <p className="muted">
            One request covers the selected competitors. Unknown provider
            outcomes keep the unit held.
          </p>
          {openJobs.length > 0 && (
            <p>Resolve open research before starting another refresh.</p>
          )}
          <Button disabled={!canStart} onClick={start}>
            Refresh ads
          </Button>
        </div>
      )}
      {capabilityError && <p role="alert">{capabilityError}</p>}
      {capability?.available === false && (
        <p className="muted">
          Research is unavailable.{" "}
          {capability.unavailableReasons.join(", ").replaceAll("_", " ")}.
        </p>
      )}
      {openJobs.length > 0 && (
        <div className="field-list">
          <h3>Open research</h3>
          {openJobs.map((job) => (
            <article key={job.id}>
              <p>
                Research {job.id} · {job.state.replaceAll("_", " ")} ·{" "}
                {job.completedCount} of {job.plannedCount} checks resolved
                {job.unknownCount > 0
                  ? ` · ${job.unknownCount} unknown outcome${job.unknownCount === 1 ? "" : "s"}`
                  : ""}
              </p>
              {job.cancelRequested ? (
                <p>Cancellation requested</p>
              ) : (
                owner &&
                uuid(job.id) && (
                  <Button
                    disabled={pending.some(
                      (command) => command.jobId === job.id,
                    )}
                    onClick={() => cancel(job)}
                  >
                    Cancel research {job.id}
                  </Button>
                )
              )}
            </article>
          ))}
        </div>
      )}
      {pending.map((command) => (
        <section
          className="field-note"
          aria-label={
            command.jobId
              ? `Cancellation request ${command.jobId}`
              : "Pending research request"
          }
          key={command.key}
        >
          {command.jobId && (
            <p>Cancellation request for research {command.jobId}</p>
          )}
          {command.targets && (
            <p>
              Research request for{" "}
              {command.targets
                .map((item) => `${item.name} version ${item.version}`)
                .join(", ")}
            </p>
          )}
          {command.busy ? (
            <p role="status">
              {command.kind === "start"
                ? "Submitting research…"
                : "Requesting cancellation…"}
            </p>
          ) : (
            command.error && (
              <>
                <p>
                  {command.kind === "start"
                    ? "Retry keeps this research request and selected versions unchanged."
                    : "Retry keeps this cancellation request unchanged."}
                </p>
                <Button onClick={() => void submit(command)}>
                  {command.kind === "start"
                    ? "Retry research request"
                    : "Retry cancellation request"}
                </Button>
              </>
            )
          )}
        </section>
      ))}
      {firstPageRequired && (
        <Button onClick={() => void readRadar()}>Reload first page</Button>
      )}
      {radarTrusted && snapshot?.resultCancelled && (
        <p>
          Only findings delivered before cancellation are included. The
          remaining research was cancelled.
        </p>
      )}
      {radarTrusted && snapshot && snapshot.staleCount > 0 && (
        <p role="status">
          {snapshot.staleCount} stale on this page. Findings are hidden when the
          competitor or its evidence has changed since capture.
        </p>
      )}
      {radarTrusted && targetsLoaded && snapshot?.observations.length ? (
        <div className="field-list">
          <h3>
            {previous ? "Previous research findings" : "Research findings"}
          </h3>
          {snapshot.observations.map((item) => {
            const target = competitors.find(
                (value) =>
                  value.id === item.competitor_id &&
                  value.version === item.current_target_version,
              ),
              url = link(item.reference_url),
              captured = time(item.captured_at),
              observedAt = time(item.observed_at);
            return (
              <article
                key={`${item.id}:${item.captured_revision}:${item.competitor_id}`}
              >
                <p>{item.excerpt}</p>
                <p className="muted">
                  Meta Ad Library observation ·{" "}
                  {target?.name ?? `Competitor ${item.competitor_id}`} · target
                  version {item.target_version} · evidence revision{" "}
                  {item.captured_revision}
                </p>
                <p className="muted">
                  {captured ? (
                    <>
                      Captured <time dateTime={captured}>{captured}</time>
                    </>
                  ) : (
                    "Capture time unavailable"
                  )}
                  {observedAt ? (
                    <>
                      {" "}
                      · Observed <time dateTime={observedAt}>{observedAt}</time>
                    </>
                  ) : (
                    " · Observation time unavailable"
                  )}
                </p>
                {url && (
                  <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    referrerPolicy="no-referrer"
                  >
                    View Meta Ad Library source
                  </a>
                )}
              </article>
            );
          })}
        </div>
      ) : (
        !loading &&
        empty && <Empty title={empty.title} description={empty.description} />
      )}
      {radarTrusted && snapshot?.resultJobId && (
        <div className="inline wrap">
          <p>
            {snapshot.deliveredCount} delivered observations ·{" "}
            {snapshot.pageCount === 1
              ? snapshot.unavailableCount + snapshot.staleCount
              : snapshot.unavailableCount}{" "}
            unavailable{snapshot.pageCount > 1 ? " at source" : ""} · Page{" "}
            {snapshot.page} of {snapshot.pageCount}
          </p>
          <Button
            disabled={loading || firstPageRequired || snapshot.page <= 1}
            onClick={() =>
              void readRadar(
                snapshot.page - 1,
                snapshot.resultJobId ?? undefined,
              )
            }
          >
            Previous page
          </Button>
          <Button
            disabled={
              loading ||
              firstPageRequired ||
              snapshot.page >= snapshot.pageCount
            }
            onClick={() =>
              void readRadar(
                snapshot.page + 1,
                snapshot.resultJobId ?? undefined,
              )
            }
          >
            Next page
          </Button>
        </div>
      )}
    </section>
  );
}
