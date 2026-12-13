"use client";

import {
  Component,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button, Empty, Icon, Modal } from "@/components/fastlane/ui";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { ApiError, useWorkspaceApi } from "@/lib/client/api-fetch";

type Competitor = {
  id: string;
  name: string;
  website: string | null;
  description: string;
  metaPageId: string | null;
  version: number;
};
type Audience = {
  id: string;
  name: string;
  description: string;
  position: number;
  version: number;
};
const competitorsPath = "/api/intelligence/workspaces/:workspaceId/competitors";
const audiencesPath = "/api/intelligence/workspaces/:workspaceId/audiences";
const key = () => crypto.randomUUID();
const competitorChangedEvent = "intelligence:competitors-changed";
const json = (
  method: string,
  body?: unknown,
  idempotencyKey?: string,
): RequestInit => ({
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  ...(idempotencyKey ? { headers: { "Idempotency-Key": idempotencyKey } } : {}),
});

class WorkspaceUnavailableBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed)
      return (
        <Empty
          title="Workspace connection unavailable"
          description="Connect a workspace to view and save Intelligence data."
        />
      );
    return this.props.children;
  }
}

function ConnectedCompetitors({
  notify,
}: {
  notify: (message: string) => void;
}) {
  const { request } = useWorkspaceApi();
  const workspace = useWorkspace();
  const canManage =
    workspace.status === "ready" &&
    workspace.selectedWorkspace?.role === "owner";
  const canManageCurrentScope = () => {
    const current = workspace.current();
    return (
      current.status === "ready" &&
      current.selectedWorkspace?.role === "owner" &&
      current.selectedWorkspace.id === workspace.selectedWorkspace?.id &&
      current.actor?.id === workspace.actor?.id &&
      current.generation === workspace.generation
    );
  };
  const [items, setItems] = useState<Competitor[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<Competitor | null>(null);
  const [name, setName] = useState("");
  const [site, setSite] = useState("");
  const [description, setDescription] = useState("");
  const [metaPageId, setMetaPageId] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ key: string; body: string } | null>(
    null,
  );
  const [archiveKey, setArchiveKey] = useState<string | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<{
    id: string;
    version: number;
    workspaceId: string;
    generation: number;
  } | null>(null);
  const reloadSequence = useRef(0);
  const reload = useCallback(async () => {
    const sequence = ++reloadSequence.current;
    setLoading(true);
    try {
      const result = await request<Competitor[]>(competitorsPath);
      if (sequence !== reloadSequence.current) return;
      setItems(result);
      setError("");
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") return;
      if (sequence !== reloadSequence.current) return;
      setError(
        cause instanceof Error
          ? cause.message
          : "Competitors could not be loaded.",
      );
    } finally {
      if (sequence === reloadSequence.current) setLoading(false);
    }
  }, [request]);
  useEffect(() => {
    setItems([]);
    setPending(null);
    setArchiveKey(null);
    setArchiveTarget(null);
    setOpen(false);
    setSelected(null);
    setName("");
    setSite("");
    setDescription("");
    setMetaPageId("");
    void reload();
    return () => {
      reloadSequence.current++;
    };
  }, [reload]);
  useEffect(() => {
    window.addEventListener(competitorChangedEvent, reload);
    return () => window.removeEventListener(competitorChangedEvent, reload);
  }, [reload]);
  const close = () => {
    setOpen(false);
    setSelected(null);
    setName("");
    setSite("");
    setDescription("");
    setMetaPageId("");
    setPending(null);
    setArchiveKey(null);
    setArchiveTarget(null);
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (
      busy ||
      loading ||
      archiveTarget ||
      archiveKey ||
      !canManageCurrentScope()
    )
      return;
    setBusy(true);
    setError("");
    const mutationSequence = ++reloadSequence.current;
    try {
      const body = JSON.stringify({
        name,
        website: site || null,
        description,
        metaPageId: metaPageId || null,
        ...(selected ? { expectedVersion: selected.version } : {}),
      });
      if (pending && pending.body !== body)
        throw new Error("Retry the saved change or cancel it before editing.");
      const requestKey = pending?.key ?? key();
      setPending({ key: requestKey, body });
      if (selected)
        await request(
          `${competitorsPath}/${selected.id}`,
          json("PATCH", JSON.parse(body), requestKey),
        );
      else
        await request(
          competitorsPath,
          json("POST", JSON.parse(body), requestKey),
        );
      await reload();
      close();
      window.dispatchEvent(new Event(competitorChangedEvent));
      notify(selected ? "Competitor saved" : "Competitor added");
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") return;
      if (mutationSequence === reloadSequence.current) setLoading(false);
      setError(
        cause instanceof Error
          ? cause.message
          : "The change could not be saved.",
      );
    } finally {
      setBusy(false);
    }
  };
  const archive = async () => {
    if (
      !selected ||
      !archiveTarget ||
      pending ||
      busy ||
      loading ||
      !canManageCurrentScope() ||
      archiveTarget.id !== selected.id ||
      archiveTarget.version !== selected.version ||
      archiveTarget.workspaceId !== workspace.selectedWorkspace?.id ||
      archiveTarget.generation !== workspace.generation
    )
      return;
    if (
      !archiveKey &&
      items.find((item) => item.id === archiveTarget.id)?.version !==
        archiveTarget.version
    ) {
      setError("Competitor changed. Cancel and reopen it before removing.");
      return;
    }
    setBusy(true);
    setError("");
    const mutationSequence = ++reloadSequence.current;
    try {
      const requestKey = archiveKey ?? key();
      setArchiveKey(requestKey);
      await request(
        `${competitorsPath}/${archiveTarget.id}`,
        json("DELETE", { expectedVersion: archiveTarget.version }, requestKey),
      );
      await reload();
      close();
      window.dispatchEvent(new Event(competitorChangedEvent));
      notify("Competitor removed");
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") return;
      if (mutationSequence === reloadSequence.current) setLoading(false);
      setError(
        cause instanceof Error
          ? cause.message
          : "The competitor could not be removed.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="split-heading">
        <h2>
          Competitors <span className="tag">{items.length}</span>
        </h2>
        <Button
          disabled={!canManage || loading || busy}
          onClick={() => {
            if (canManageCurrentScope()) setOpen(true);
          }}
        >
          <Icon name="plus" size={16} /> Add
        </Button>
      </div>
      {!canManage && (
        <p className="muted">Workspace owners can change competitors.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {loading ? (
        <p role="status">Loading competitors…</p>
      ) : items.length ? (
        <div className="surface field-list">
          {items.map((item) => (
            <button
              className="competitor-row"
              disabled={!canManage || loading || busy}
              key={item.id}
              type="button"
              onClick={() => {
                if (!canManageCurrentScope()) return;
                setSelected(item);
                setName(item.name);
                setSite(item.website ?? "");
                setDescription(item.description);
                setMetaPageId(item.metaPageId ?? "");
                setOpen(true);
              }}
            >
              <span className="competitor-avatar">{item.name.slice(0, 2)}</span>
              <span>
                <strong>{item.name}</strong>
                <small>{item.website || "No website"}</small>
                {item.description && <p>{item.description}</p>}
              </span>
              <Icon name="chevron" size={16} />
            </button>
          ))}
        </div>
      ) : (
        <Empty
          title="No competitors yet"
          description="Add competitors to keep their public activity in one workspace."
        />
      )}
      {open && (
        <Modal
          title={selected ? "Competitor" : "Add a competitor"}
          onClose={close}
        >
          <form onSubmit={save}>
            <p>Competitors are saved to the selected workspace.</p>
            <label>
              Name
              <input
                required
                maxLength={160}
                value={name}
                disabled={
                  !canManage ||
                  busy ||
                  loading ||
                  Boolean(pending) ||
                  Boolean(archiveKey) ||
                  Boolean(archiveTarget)
                }
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label>
              Website
              <input
                maxLength={2048}
                value={site}
                disabled={
                  !canManage ||
                  busy ||
                  loading ||
                  Boolean(pending) ||
                  Boolean(archiveKey) ||
                  Boolean(archiveTarget)
                }
                onChange={(event) => setSite(event.target.value)}
                placeholder="example.com"
              />
            </label>
            <label>
              Description
              <textarea
                maxLength={4000}
                value={description}
                disabled={
                  !canManage ||
                  busy ||
                  loading ||
                  Boolean(pending) ||
                  Boolean(archiveKey) ||
                  Boolean(archiveTarget)
                }
                onChange={(event) => setDescription(event.target.value)}
              />
            </label>
            <label>
              Meta Page ID
              <input
                inputMode="numeric"
                pattern="[0-9]{1,32}"
                maxLength={32}
                value={metaPageId}
                disabled={
                  !canManage ||
                  busy ||
                  loading ||
                  Boolean(pending) ||
                  Boolean(archiveKey) ||
                  Boolean(archiveTarget)
                }
                onChange={(event) => setMetaPageId(event.target.value)}
                placeholder="Optional, for Ad Library lookup"
              />
            </label>
            {error && <p role="alert">{error}</p>}
            {archiveTarget && selected && <p>Remove {selected.name}?</p>}
            <div className="modal-actions">
              {selected && (
                <Button
                  className="danger"
                  disabled={!canManage || busy || loading || Boolean(pending)}
                  onClick={() => {
                    if (archiveTarget) void archive();
                    else if (
                      canManageCurrentScope() &&
                      !busy &&
                      !loading &&
                      !pending &&
                      workspace.selectedWorkspace
                    )
                      setArchiveTarget({
                        id: selected.id,
                        version: selected.version,
                        workspaceId: workspace.selectedWorkspace.id,
                        generation: workspace.generation,
                      });
                  }}
                >
                  {archiveKey
                    ? "Retry remove"
                    : archiveTarget
                      ? "Confirm remove"
                      : "Remove"}
                </Button>
              )}
              <Button
                disabled={busy}
                onClick={() => {
                  if (archiveTarget) {
                    setArchiveTarget(null);
                    setError("");
                  } else close();
                }}
              >
                Cancel
              </Button>
              {!archiveTarget && (
                <Button
                  className="dark"
                  type="submit"
                  disabled={
                    !canManage || busy || loading || Boolean(archiveKey)
                  }
                >
                  {busy
                    ? "Saving…"
                    : pending
                      ? "Retry save"
                      : selected
                        ? "Save"
                        : "Add competitor"}
                </Button>
              )}
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

export function CompetitorClient({
  notify,
}: {
  notify: (message: string) => void;
}) {
  return (
    <WorkspaceUnavailableBoundary>
      <ConnectedCompetitors notify={notify} />
    </WorkspaceUnavailableBoundary>
  );
}

function ConnectedAudiences({ notify }: { notify: (message: string) => void }) {
  const { request } = useWorkspaceApi();
  const [setVersion, setSetVersion] = useState(1);
  const [savedDraft, setSavedDraft] = useState<Audience[]>([]);
  const [draft, setDraft] = useState<Audience[]>([]);
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<{ key: string; body: string } | null>(
    null,
  );
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const result = await request<{ setVersion: number; items: Audience[] }>(
        audiencesPath,
      );
      setSetVersion(result.setVersion);
      setDraft(result.items);
      setSavedDraft(result.items);
      setPending(null);
      setError("");
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") return;
      setError(
        cause instanceof Error
          ? cause.message
          : "Audiences could not be loaded.",
      );
    } finally {
      setLoading(false);
    }
  }, [request]);
  useEffect(() => {
    setDraft([]);
    setPending(null);
    void reload();
  }, [reload]);
  const add = () => {
    const clean = name.trim();
    if (!clean) return;
    setDraft((current) => [
      ...current,
      {
        id: "",
        name: clean,
        description: "",
        position: current.length,
        version: 1,
      },
    ]);
    setName("");
  };
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const body = JSON.stringify({
        expectedSetVersion: setVersion,
        items: draft.map(({ id, name: itemName, description }) => ({
          ...(id ? { id } : {}),
          name: itemName,
          description,
        })),
      });
      if (pending && pending.body !== body)
        throw new Error("Retry the saved change or reload before editing.");
      const requestKey = pending?.key ?? key();
      setPending({ key: requestKey, body });
      const result = await request<{ setVersion: number; items: Audience[] }>(
        audiencesPath,
        json("PUT", JSON.parse(body), requestKey),
      );
      setSetVersion(result.setVersion);
      setDraft(result.items);
      setSavedDraft(result.items);
      setPending(null);
      notify("Audiences saved");
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") return;
      setError(
        cause instanceof Error
          ? cause.message
          : "Audiences could not be saved.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="surface section-space">
      <div className="split-heading">
        <h2>Audiences</h2>
        <div className="modal-actions">
          <Button
            disabled={busy || loading || Boolean(pending)}
            onClick={() => setDraft(savedDraft)}
          >
            Discard
          </Button>
          <Button
            className="dark"
            disabled={busy || loading}
            onClick={() => void save()}
          >
            {pending ? "Retry Done" : "Done"}
          </Button>
        </div>
      </div>
      <p>
        Keep the audience order and edits together; Done saves the whole set
        atomically.
      </p>
      {error && <p role="alert">{error}</p>}
      {loading ? (
        <p role="status">Loading audiences…</p>
      ) : (
        <>
          {draft.map((item, index) => (
            <div className="inline" key={item.id || `draft-${index}`}>
              <input
                aria-label="Audience name"
                value={item.name}
                disabled={busy || Boolean(pending)}
                onChange={(event) =>
                  setDraft((current) =>
                    current.map((row, rowIndex) =>
                      rowIndex === index
                        ? { ...row, name: event.target.value }
                        : row,
                    ),
                  )
                }
              />
              <Button
                disabled={busy || Boolean(pending)}
                onClick={() =>
                  setDraft((current) =>
                    current.filter((_, rowIndex) => rowIndex !== index),
                  )
                }
              >
                Remove
              </Button>
            </div>
          ))}
          <form
            className="inline"
            onSubmit={(event) => {
              event.preventDefault();
              add();
            }}
          >
            <input
              aria-label="New audience"
              value={name}
              disabled={busy || Boolean(pending)}
              onChange={(event) => setName(event.target.value)}
              placeholder="Add an audience"
              maxLength={160}
            />
            <Button type="submit" disabled={busy || Boolean(pending)}>
              Add
            </Button>
          </form>
        </>
      )}
    </section>
  );
}

export function AudienceClient({
  notify,
}: {
  notify: (message: string) => void;
}) {
  return (
    <WorkspaceUnavailableBoundary>
      <ConnectedAudiences notify={notify} />
    </WorkspaceUnavailableBoundary>
  );
}

function ConnectedRadar({ notify }: { notify: (message: string) => void }) {
  const { request } = useWorkspaceApi();
  const [snapshot, setSnapshot] = useState<{
    generation: number;
    status: string;
    activeCompetitorCount: number;
    newestRefresh: { id: string; state: string } | null;
    observations: Array<{
      id: string;
      excerpt: string;
      reference_url: string | null;
      stale: boolean;
    }>;
  } | null>(null);
  const [ids, setIds] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [unavailableReasons, setUnavailableReasons] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const pollingStartedAt = useRef<{ id: string; startedAt: number } | null>(
    null,
  );
  const refreshSequence = useRef(0);
  const snapshotRef = useRef<typeof snapshot>(null);
  const clearSnapshot = useCallback(() => {
    snapshotRef.current = null;
    setSnapshot(null);
    setIds([]);
    setReady(false);
    setUnavailableReasons([]);
  }, []);
  const refresh = useCallback(async () => {
    const sequence = ++refreshSequence.current;
    setLoading(true);
    try {
      const [radar, competitors, capabilities] = await Promise.all([
        request<typeof snapshot>(
          "/api/intelligence/workspaces/:workspaceId/radar",
        ),
        request<Competitor[]>(competitorsPath),
        request<{
          research: {
            meta: boolean;
            billing: boolean;
            durableWorker: boolean;
            privacy: boolean;
            unavailableReasons: string[];
          };
        }>("/api/intelligence/workspaces/:workspaceId/capabilities"),
      ]);
      if (!radar) throw new Error("Radar snapshot is unavailable.");
      if (sequence !== refreshSequence.current) return;
      if (
        snapshotRef.current &&
        radar.generation < snapshotRef.current.generation
      ) {
        clearSnapshot();
        setError(
          "Radar returned an older workspace snapshot. Refresh to retry.",
        );
        return;
      }
      snapshotRef.current = radar;
      setSnapshot(radar);
      setIds(competitors.map((item) => item.id));
      setReady(
        Boolean(
          capabilities.research.meta &&
            capabilities.research.billing &&
            capabilities.research.durableWorker,
        ),
      );
      setUnavailableReasons(capabilities.research.unavailableReasons);
      setError("");
    } catch (cause) {
      if (sequence !== refreshSequence.current) return;
      if (cause instanceof Error && cause.name === "AbortError") return;
      clearSnapshot();
      setError(
        cause instanceof Error ? cause.message : "Radar could not be loaded.",
      );
    } finally {
      if (sequence === refreshSequence.current) setLoading(false);
    }
  }, [clearSnapshot, request]);
  useEffect(() => {
    refreshSequence.current++;
    clearSnapshot();
    setReady(false);
    setUnavailableReasons([]);
    void refresh();
  }, [clearSnapshot, refresh]);
  useEffect(() => {
    const interval = window.setInterval(() => void refresh(), 30_000);
    const competitorChanged = () => void refresh();
    window.addEventListener(competitorChangedEvent, competitorChanged);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener(competitorChangedEvent, competitorChanged);
    };
  }, [refresh]);
  useEffect(() => {
    const state = snapshot?.newestRefresh?.state;
    const jobId = snapshot?.newestRefresh?.id;
    if (!jobId || (state !== "queued" && state !== "running")) {
      pollingStartedAt.current = null;
      return;
    }
    if (pollingStartedAt.current?.id !== jobId)
      pollingStartedAt.current = { id: jobId, startedAt: Date.now() };
    const startedAt = pollingStartedAt.current?.startedAt ?? Date.now();
    const interval = window.setInterval(() => {
      if (Date.now() - startedAt >= 30_000) {
        window.clearInterval(interval);
        return;
      }
      void refresh();
    }, 3_000);
    return () => window.clearInterval(interval);
  }, [refresh, snapshot?.newestRefresh?.id, snapshot?.newestRefresh?.state]);
  const start = async () => {
    try {
      await request(
        "/api/intelligence/workspaces/:workspaceId/research-jobs",
        json("POST", { type: "competitor_ads", competitorIds: ids }, key()),
      );
      notify("Competitor research queued");
      await refresh();
    } catch (cause) {
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status))
        clearSnapshot();
      setError(
        cause instanceof Error ? cause.message : "Research is unavailable.",
      );
    }
  };
  return (
    <WorkspaceUnavailableBoundary>
      <section className="surface section-space">
        <div className="split-heading">
          <h2>Competitor Radar</h2>
          <Button disabled={!ready || !ids.length} onClick={() => void start()}>
            Refresh ads
          </Button>
        </div>
        {error && <p role="alert">{error}</p>}
        <p>
          {loading
            ? "Loading Radar…"
            : snapshot
              ? `${snapshot.activeCompetitorCount} active competitors · ${snapshot.status.replaceAll("_", " ")}`
              : "Radar unavailable"}
        </p>
        {!ready && unavailableReasons.length > 0 && (
          <p className="muted">
            Refresh unavailable:{" "}
            {unavailableReasons.join(", ").replaceAll("_", " ")}.
          </p>
        )}
        {snapshot?.observations.length ? (
          <div className="field-list">
            {snapshot.observations.map((item) => (
              <article key={item.id}>
                <p>
                  {item.excerpt || "Public ad observation"}
                  {item.stale ? " · older competitor version" : ""}
                </p>
                {item.reference_url && (
                  <a href={item.reference_url} target="_blank" rel="noreferrer">
                    View source
                  </a>
                )}
              </article>
            ))}
          </div>
        ) : (
          <Empty
            title="No competitor ads yet"
            description="Radar shows source-linked Meta Ad Library observations after a configured research run."
          />
        )}
      </section>
    </WorkspaceUnavailableBoundary>
  );
}

export function RadarClient({ notify }: { notify: (message: string) => void }) {
  return (
    <WorkspaceUnavailableBoundary>
      <ConnectedRadar notify={notify} />
    </WorkspaceUnavailableBoundary>
  );
}
