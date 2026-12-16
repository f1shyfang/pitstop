"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/fastlane/ui";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { ApiError, useWorkspaceApi } from "@/lib/client/api-fetch";

type SourceType = "customer_sources" | "trend_sources";
type Capability = { available: boolean; unavailableReasons: string[] };
type Finding = {
  evidenceId: string;
  revision: number;
  excerpt: string;
  referenceUrl: string | null;
  capturedAt: string;
  provider: string;
  providerVersion: string | null;
  sourceClass: string;
};
type Job = {
  id: string;
  type: string;
  state: string;
  billing_state: string;
  pilotSource: boolean;
  cancelRequested: boolean;
  safe_reason?: string | null;
  sourceResults?: {
    deliveredCount: number;
    unavailableCount: number;
    findings: Finding[];
  };
};
type Command = {
  kind: "start" | "cancel";
  path: string;
  body: string;
  key: string;
  jobId?: string;
};
const base = "/api/intelligence/workspaces/:workspaceId";
const jobsPath = `${base}/research-jobs`;
const sourceType = (value: string): value is SourceType =>
  value === "customer_sources" || value === "trend_sources";
const message = (cause: unknown) =>
  cause instanceof Error
    ? cause.message
    : "Research is unavailable. Refresh to retry.";
function sourceLink(value: string | null) {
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

export function PublicSourceResearchClient({
  evidenceGeneration = 0,
  evidencePending = false,
  onFindings,
}: {
  evidenceGeneration?: number;
  evidencePending?: boolean;
  onFindings?: () => void;
}) {
  const workspace = useWorkspace();
  if (
    workspace.status !== "ready" ||
    !workspace.actor ||
    !workspace.selectedWorkspace
  )
    return null;
  return (
    <PublicSourceResearch
      key={[
        workspace.actor.id,
        workspace.selectedWorkspace.id,
        workspace.generation,
        workspace.selectedWorkspace.role,
      ].join("\u0000")}
      evidenceGeneration={evidenceGeneration}
      evidencePending={evidencePending}
      onFindings={onFindings}
    />
  );
}

function PublicSourceResearch({
  evidenceGeneration,
  evidencePending,
  onFindings,
}: {
  onFindings?: () => void;
  evidenceGeneration: number;
  evidencePending: boolean;
}) {
  const workspace = useWorkspace();
  const { request } = useWorkspaceApi();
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
  const historySequence = useRef(0);
  const detailSequence = useRef(0);
  const detailBusy = useRef(false);
  const commandBusy = useRef(false);
  const commands = useRef<Command[]>([]);
  const onFindingsRef = useRef(onFindings);
  onFindingsRef.current = onFindings;
  const lastFindings = useRef("");
  const observedStatuses = useRef(
    new Map<string, Pick<Job, "state" | "billing_state" | "cancelRequested">>(),
  );
  const selectedRef = useRef<string | null>(null);
  const evidenceRef = useRef({
    generation: evidenceGeneration,
    pending: evidencePending,
  });
  evidenceRef.current = {
    generation: evidenceGeneration,
    pending: evidencePending,
  };
  const [type, setType] = useState<SourceType>("customer_sources");
  const [query, setQuery] = useState("");
  const [capabilities, setCapabilities] = useState<
    Partial<Record<SourceType, Capability>>
  >({});
  const [capabilityError, setCapabilityError] = useState("");
  const [history, setHistory] = useState<Job[]>([]);
  const [historyError, setHistoryError] = useState("");
  const [historyLoading, setHistoryLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Job | null>(null);
  const [detailEpoch, setDetailEpoch] = useState(evidenceGeneration);
  const [detailError, setDetailError] = useState("");
  const [detailLoading, setDetailLoading] = useState(false);
  const [pendingCommands, setPendingCommands] = useState<Command[]>([]);
  const pending = pendingCommands.some((item) => item.kind === "start");
  const [writing, setWriting] = useState(false);
  const [writeError, setWriteError] = useState("");
  const [notice, setNotice] = useState("");
  const [pollPaused, setPollPaused] = useState(false);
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
  const loadHistory = useCallback(() => {
    const attempt = ++historySequence.current;
    const live = () => current() && historySequence.current === attempt;
    observedStatuses.current.clear();
    setHistoryLoading(true);
    setHistoryError("");
    setCapabilityError("");
    setCapabilities({});
    // A readiness outage must not block reading or cancelling existing work.
    void requestRef
      .current<{
        research?: {
          sourceDiscovery?: Partial<Record<SourceType, Capability>>;
        };
      }>(`${base}/capabilities`)
      .then((caps) => {
        if (live()) setCapabilities(caps.research?.sourceDiscovery ?? {});
      })
      .catch((error) => {
        if (live()) setCapabilityError(message(error));
      });
    void requestRef
      .current<Job[]>(jobsPath)
      .then((rows) => {
        if (!live()) return;
        setHistory(
          rows
            .filter((row) => row.pilotSource === true && sourceType(row.type))
            .map((row) => ({
              ...row,
              ...observedStatuses.current.get(row.id),
            })),
        );
      })
      .catch((error) => {
        if (!live()) return;
        setHistory([]);
        setHistoryError(message(error));
      })
      .finally(() => {
        if (live()) setHistoryLoading(false);
      });
  }, [current]);
  const readDetail = useCallback(
    async (id: string, poll = false) => {
      if (
        !current() ||
        evidenceRef.current.pending ||
        (poll && detailBusy.current)
      )
        return;
      const attempt = ++detailSequence.current;
      const epoch = evidenceRef.current.generation;
      detailBusy.current = true;
      setSelectedId(id);
      selectedRef.current = id;
      setDetailError("");
      if (!poll) {
        setDetail(null);
        setDetailLoading(true);
        setPollPaused(false);
      }
      try {
        const row = await requestRef.current<Job>(
          `${jobsPath}/${encodeURIComponent(id)}`,
        );
        if (
          !current() ||
          attempt !== detailSequence.current ||
          evidenceRef.current.pending ||
          evidenceRef.current.generation !== epoch
        )
          return;
        if (row.id !== id || row.pilotSource !== true || !sourceType(row.type))
          throw Error("This public-source research job is unavailable.");
        const status = {
          state: row.state,
          billing_state: row.billing_state,
          cancelRequested: row.cancelRequested,
        };
        observedStatuses.current.set(id, status);
        setHistory((items) =>
          items.map((item) => (item.id === id ? { ...item, ...status } : item)),
        );
        if (row.sourceResults?.deliveredCount) {
          const signature = JSON.stringify([
            row.id,
            row.sourceResults.unavailableCount,
            row.sourceResults.findings.map(({ evidenceId, revision }) => [
              evidenceId,
              revision,
            ]),
          ]);
          if (signature !== lastFindings.current) {
            lastFindings.current = signature;
            onFindingsRef.current?.();
          }
        }
        setDetail(row);
        setDetailEpoch(epoch);
      } catch (cause) {
        if (current() && attempt === detailSequence.current) {
          setDetail(null);
          setDetailError(message(cause));
        }
      } finally {
        if (current() && attempt === detailSequence.current) {
          detailBusy.current = false;
          setDetailLoading(false);
        }
      }
    },
    [current],
  );
  useEffect(() => {
    alive.current = true;
    void loadHistory();
    return () => {
      alive.current = false;
      historySequence.current++;
      detailSequence.current++;
    };
  }, [loadHistory]);
  useEffect(() => {
    detailSequence.current++;
    detailBusy.current = false;
    setDetail(null);
    setDetailError("");
    setDetailLoading(false);
    setDetailEpoch(evidenceGeneration);
    if (!evidencePending && selectedRef.current)
      void readDetail(selectedRef.current);
  }, [evidenceGeneration, evidencePending, readDetail]);
  const detailState = detail?.state;
  useEffect(() => {
    if (
      !selectedId ||
      evidencePending ||
      !detailState ||
      !["queued", "running"].includes(detailState)
    )
      return;
    const started = Date.now();
    const timer = window.setInterval(() => {
      if (Date.now() - started >= 30_000) {
        window.clearInterval(timer);
        setPollPaused(true);
        return;
      }
      void readDetail(selectedId, true);
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [selectedId, evidencePending, detailState, readDetail]);
  function keepCommands(next: Command[]) {
    commands.current = next;
    setPendingCommands(next);
  }
  function forget(command: Command) {
    keepCommands(commands.current.filter((item) => item !== command));
  }
  async function execute(command: Command) {
    if (
      !current(true) ||
      commandBusy.current ||
      !commands.current.includes(command)
    )
      return;
    commandBusy.current = true;
    setWriting(true);
    setWriteError("");
    setNotice("");
    try {
      const result = await requestRef.current<{
        id: string;
        cancelRequested?: boolean;
      }>(command.path, {
        method: "POST",
        body: command.body,
        headers: { "Idempotency-Key": command.key },
      });
      if (!current(true) || !commands.current.includes(command)) return;
      forget(command);
      if (command.kind === "start") setQuery("");
      setNotice(
        command.kind === "start"
          ? "Research request accepted."
          : result.cancelRequested === false
            ? "The job had already finished. No new cancellation was requested."
            : "Cancellation submitted. Check the current research status.",
      );
      loadHistory();
      const id = command.jobId ?? result.id;
      if (current() && id) {
        setSelectedId(id);
        selectedRef.current = id;
        await readDetail(id);
      }
    } catch (cause) {
      if (!current() || !commands.current.includes(command)) return;
      setWriteError(message(cause));
      if (
        cause instanceof ApiError &&
        cause.status >= 400 &&
        cause.status < 500
      ) {
        forget(command);
      }
    } finally {
      if (current()) {
        commandBusy.current = false;
        setWriting(false);
      }
    }
  }
  function start() {
    if (
      !current(true) ||
      commandBusy.current ||
      commands.current.some((item) => item.kind === "start") ||
      capabilities[type]?.available !== true ||
      query.trim().length < 3 ||
      query.length > 500
    )
      return;
    const command: Command = {
      kind: "start",
      path: jobsPath,
      body: JSON.stringify({ type, query: query.trim() }),
      key: crypto.randomUUID(),
    };
    keepCommands([...commands.current, command]);
    void execute(command);
  }
  function cancel() {
    if (
      !current(true) ||
      !detail ||
      detail.cancelRequested ||
      !["queued", "running"].includes(detail.state) ||
      commandBusy.current ||
      commands.current.some((item) => item.jobId === detail.id)
    )
      return;
    const command: Command = {
      kind: "cancel",
      path: `${jobsPath}/${encodeURIComponent(detail.id)}`,
      jobId: detail.id,
      body: JSON.stringify({ action: "cancel" }),
      key: crypto.randomUUID(),
    };
    keepCommands([...commands.current, command]);
    void execute(command);
  }
  const available = capabilities[type]?.available === true;
  const showDetail =
    !evidencePending && detailEpoch === evidenceGeneration ? detail : null;
  const results = showDetail?.sourceResults;
  return (
    <section
      className="surface section-space"
      aria-label="Public source research"
    >
      <div className="split-heading">
        <h2>Public source research</h2>
        <Button
          disabled={historyLoading}
          onClick={() => {
            void loadHistory();
            if (selectedRef.current) void readDetail(selectedRef.current);
          }}
        >
          Refresh research history
        </Button>
      </div>
      <p className="muted">
        Search public customer or trend sources. Findings keep their captured
        source revisions. Sharing and automated analysis are unavailable.
      </p>
      {owner && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            start();
          }}
        >
          <label>
            Source research type
            <select
              value={type}
              disabled={writing || !!pending}
              onChange={(event) => {
                if (
                  sourceType(event.target.value) &&
                  !commands.current.some((item) => item.kind === "start")
                )
                  setType(event.target.value);
              }}
            >
              <option value="customer_sources">Customer sources</option>
              <option value="trend_sources">Trend sources</option>
            </select>
          </label>
          <label>
            Public source query
            <textarea
              maxLength={500}
              value={query}
              disabled={writing || !!pending}
              onChange={(event) => {
                if (!commands.current.some((item) => item.kind === "start"))
                  setQuery(event.target.value);
              }}
            />
          </label>
          <p className="muted">
            Use 3–500 characters. Submit public search terms.
          </p>
          {!available && (
            <p>
              New {type === "customer_sources" ? "customer" : "trend"} searches
              are unavailable.{" "}
              {(
                capabilities[type]?.unavailableReasons ?? [
                  "source readiness unavailable",
                ]
              )
                .join(", ")
                .replaceAll("_", " ")}
            </p>
          )}
          <Button
            type="submit"
            disabled={
              !available ||
              writing ||
              !!pending ||
              query.trim().length < 3 ||
              query.length > 500
            }
          >
            Search public sources
          </Button>
        </form>
      )}
      {capabilityError && (
        <p role="alert">
          Search readiness could not be loaded. {capabilityError}
        </p>
      )}
      {writeError && <p role="alert">{writeError}</p>}
      {notice && <p role="status">{notice}</p>}
      {writing && <p role="status">Submitting research request…</p>}
      {!writing &&
        owner &&
        pendingCommands.map((command) => (
          <p key={command.key}>
            {command.kind === "start"
              ? "The search outcome is uncertain."
              : `Cancellation of ${command.jobId} is uncertain.`}{" "}
            <Button onClick={() => void execute(command)}>
              {pendingCommands.length === 1
                ? "Retry exact request"
                : command.kind === "start"
                  ? "Retry exact search"
                  : `Retry cancellation ${command.jobId}`}
            </Button>
          </p>
        ))}
      {historyLoading && <p role="status">Loading research history…</p>}
      {historyError && <p role="alert">{historyError}</p>}
      <p className="muted">
        Public-source jobs from the most recent 50 research records.
      </p>
      {!historyLoading && !historyError && history.length === 0 && (
        <p>No recent public-source research.</p>
      )}
      {history.map((row) => (
        <article key={row.id} className="surface section-space">
          <p>
            {row.type === "customer_sources"
              ? "Customer sources"
              : "Trend sources"}{" "}
            · {row.state} · {row.id}
            {row.cancelRequested ? " · Cancellation requested" : ""}
          </p>
          <Button
            disabled={evidencePending}
            onClick={() => void readDetail(row.id)}
          >
            Open research {row.id}
          </Button>
        </article>
      ))}
      {evidencePending && (
        <p role="status">
          Findings are hidden while evidence changes are unresolved.
        </p>
      )}
      {selectedId && (
        <section aria-label="Research status" className="surface section-space">
          <div className="inline">
            <Button
              disabled={detailLoading || evidencePending}
              onClick={() => void readDetail(selectedId)}
            >
              Refresh research status
            </Button>
            <Button
              onClick={() => {
                detailSequence.current++;
                detailBusy.current = false;
                selectedRef.current = null;
                setSelectedId(null);
                setDetail(null);
                setDetailError("");
                setDetailLoading(false);
              }}
            >
              Close research
            </Button>
          </div>
          {detailLoading && <p role="status">Loading research status…</p>}
          {detailError && <p role="alert">{detailError}</p>}
          {pollPaused && (
            <p>Automatic status checks paused. Refresh status to continue.</p>
          )}
          {showDetail && (
            <>
              <p>
                Research {showDetail.state} · Accounting{" "}
                {showDetail.billing_state}
              </p>
              {showDetail.cancelRequested && <p>Cancellation was requested.</p>}
              {showDetail.billing_state === "unknown" && (
                <p>
                  The provider outcome is unknown. Usage remains unresolved. No
                  automatic redispatch occurs.
                </p>
              )}
              {showDetail.safe_reason && (
                <p>{showDetail.safe_reason.replaceAll("_", " ")}</p>
              )}
              {owner &&
                ["queued", "running"].includes(showDetail.state) &&
                !showDetail.cancelRequested && (
                  <Button
                    disabled={
                      writing ||
                      pendingCommands.some(
                        (command) => command.jobId === showDetail.id,
                      )
                    }
                    onClick={cancel}
                  >
                    Cancel research
                  </Button>
                )}
              {!results && (
                <p>
                  Findings are unavailable. Refresh research status to retry.
                </p>
              )}
              {results && (
                <>
                  <p>
                    {results.deliveredCount} delivered ·{" "}
                    {results.unavailableCount} unavailable
                  </p>
                  {showDetail.state === "succeeded" &&
                    showDetail.billing_state === "settled" &&
                    results.deliveredCount === 0 &&
                    results.unavailableCount === 0 && (
                      <p>No public sources were returned.</p>
                    )}
                  {results.unavailableCount > 0 && (
                    <p>
                      Some captured findings are unavailable after evidence
                      changes.
                    </p>
                  )}
                  {results.findings.map((finding) => {
                    const href = sourceLink(finding.referenceUrl);
                    return (
                      <article
                        key={`${finding.evidenceId}:${finding.revision}`}
                        className="surface section-space"
                      >
                        <p style={{ whiteSpace: "pre-wrap" }}>
                          {finding.excerpt}
                        </p>
                        <p className="muted">
                          Revision {finding.revision} · {finding.provider}
                          {finding.providerVersion
                            ? ` ${finding.providerVersion}`
                            : ""}{" "}
                          · {finding.sourceClass.replaceAll("_", " ")} ·
                          Unverified public source
                        </p>
                        <p>
                          Captured <time>{finding.capturedAt}</time>
                        </p>
                        {href && (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            referrerPolicy="no-referrer"
                          >
                            Open public source
                          </a>
                        )}
                      </article>
                    );
                  })}
                </>
              )}
            </>
          )}
        </section>
      )}
    </section>
  );
}
