"use client";

import {
  Component,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button, Empty, Icon, Modal } from "@/components/fastlane/ui";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { ApiError, useWorkspaceApi } from "@/lib/client/api-fetch";
import { CompetitorRadarClient } from "./competitor-radar";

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

type CompetitorProps = {
  notify: (message: string) => void;
  onEditingChange?: (open: boolean) => void;
};

function ConnectedCompetitors({ notify, onEditingChange }: CompetitorProps) {
  const { request } = useWorkspaceApi();
  const workspace = useWorkspace();
  const mounted = useRef(false);
  const requestRef = useRef(request);
  useLayoutEffect(() => {
    requestRef.current = request;
  }, [request]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const canManage =
    workspace.status === "ready" &&
    workspace.selectedWorkspace?.role === "owner";
  const canManageCurrentScope = () => {
    if (!mounted.current) return false;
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
  useLayoutEffect(() => {
    if (!open) return;
    onEditingChange?.(true);
    return () => onEditingChange?.(false);
  }, [onEditingChange, open]);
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
  const [readError, setReadError] = useState("");
  const reload = useCallback(async () => {
    if (!mounted.current) return;
    const sequence = ++reloadSequence.current;
    setLoading(true);
    try {
      const result = await requestRef.current<Competitor[]>(competitorsPath);
      if (sequence !== reloadSequence.current) return;
      setItems(result);
      setReadError("");
    } catch (cause) {
      if (!mounted.current || sequence !== reloadSequence.current) return;
      setReadError(
        cause instanceof Error
          ? cause.message
          : "Competitors could not be loaded.",
      );
    } finally {
      if (sequence === reloadSequence.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void reload();
    return () => {
      reloadSequence.current++;
    };
  }, [reload]);
  const ownChange = useRef<Event | null>(null);
  useEffect(() => {
    const changed = (event: Event) => {
      if (event !== ownChange.current) void reload();
    };
    window.addEventListener(competitorChangedEvent, changed);
    return () => window.removeEventListener(competitorChangedEvent, changed);
  }, [reload]);
  const refreshCompetitors = (notice?: string) => {
    // An acknowledged write invalidates Radar even if the editor's own
    // readback stalls or the user closes the drawer while it loads.
    const readback = reload();
    const sequence = reloadSequence.current;
    ownChange.current = new Event(competitorChangedEvent);
    window.dispatchEvent(ownChange.current);
    ownChange.current = null;
    void readback.then(() => {
      if (
        notice &&
        sequence === reloadSequence.current &&
        canManageCurrentScope()
      )
        notify(notice);
    });
  };
  const close = () => {
    setError("");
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
      if (!canManageCurrentScope()) return;
      close();
      refreshCompetitors(selected ? "Competitor saved" : "Competitor added");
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
      if (!canManageCurrentScope()) return;
      close();
      refreshCompetitors("Competitor removed");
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
          disabled={!canManage || loading || busy || !!readError || open}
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
      ) : readError ? (
        <>
          <p role="alert">{readError}</p>
          <Button disabled={busy} onClick={() => void reload()}>
            Retry loading competitors
          </Button>
        </>
      ) : items.length ? (
        <div className="surface field-list">
          {items.map((item) => (
            <button
              className="competitor-row"
              disabled={!canManage || loading || busy || open}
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
          onClose={() => {
            if (!busy && !pending && !archiveKey) close();
          }}
        >
          <form onSubmit={save}>
            <p>Competitors are saved to the selected workspace.</p>
            {busy && (
              <p role="status">
                Wait for the request to finish before closing.
              </p>
            )}
            {!busy && (pending || archiveKey) && (
              <p role="status">
                The change could not be confirmed. Retry sends the same request.
                Stopping retries does not undo a change that was already saved.
              </p>
            )}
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
                  } else {
                    close();
                    if ((pending || archiveKey) && canManageCurrentScope())
                      refreshCompetitors();
                  }
                }}
              >
                {(pending || archiveKey) && !archiveTarget
                  ? "Stop retrying"
                  : "Cancel"}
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

function WorkspaceCompetitors(props: CompetitorProps) {
  const workspace = useWorkspace();
  if (workspace.status === "loading")
    return <p role="status">Loading competitors…</p>;
  if (workspace.status === "error")
    return (
      <p role="alert">
        Workspace unavailable.{" "}
        <Button onClick={() => void workspace.refresh()}>
          Retry workspace
        </Button>
      </p>
    );
  if (workspace.status !== "ready" || !workspace.actor)
    return <p role="status">Sign in to continue.</p>;
  if (!workspace.selectedWorkspace)
    return <p role="status">Choose a workspace first.</p>;
  const scope = JSON.stringify([
    workspace.actor.id,
    workspace.selectedWorkspace.id,
    workspace.selectedWorkspace.role,
    workspace.generation,
  ]);
  return <ConnectedCompetitors key={scope} {...props} />;
}

export function CompetitorClient(props: CompetitorProps) {
  return (
    <WorkspaceUnavailableBoundary>
      <WorkspaceCompetitors {...props} />
    </WorkspaceUnavailableBoundary>
  );
}

export type AudienceEditState = {
  dirty: boolean;
  pending: boolean;
  busy: boolean;
};
type AudienceSnapshot = { setVersion: number; items: Audience[] };
type StagedAudience = Audience & { draftKey?: string };
function checkedAudiences(value: AudienceSnapshot): AudienceSnapshot {
  if (
    !value ||
    !Number.isSafeInteger(value.setVersion) ||
    value.setVersion < 1 ||
    !Array.isArray(value.items) ||
    value.items.length > 50 ||
    value.items.some(
      (row) =>
        !row ||
        typeof row.id !== "string" ||
        !row.id ||
        typeof row.name !== "string" ||
        row.name.length > 160 ||
        typeof row.description !== "string" ||
        row.description.length > 4000 ||
        !Number.isSafeInteger(row.version) ||
        row.version < 1 ||
        !Number.isSafeInteger(row.position) ||
        row.position < 0,
    ) ||
    new Set(value.items.map((row) => row.id)).size !== value.items.length
  )
    throw Error(
      "Audience readback could not be verified. Reload current audiences.",
    );
  return value;
}
const audienceItems = (items: Audience[]) =>
  items.map(({ id, name, description }) => ({
    ...(id ? { id } : {}),
    name,
    description,
  }));
function ConnectedAudiences({
  notify,
  onStateChange,
}: {
  notify: (message: string) => void;
  onStateChange?: (state: AudienceEditState) => void;
}) {
  const workspace = useWorkspace();
  const { request } = useWorkspaceApi();
  const requestRef = useRef(request);
  requestRef.current = request;
  const alive = useRef(false);
  const sequence = useRef(0);
  const readFlight = useRef(false);
  const writeFlight = useRef(false);
  const pendingRef = useRef<{ key: string; body: string } | null>(null);
  const [snapshot, setSnapshot] = useState<AudienceSnapshot | null>(null);
  const [draft, setDraft] = useState<StagedAudience[]>([]);
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<{ key: string; body: string } | null>(
    null,
  );
  const [conflicted, setConflicted] = useState(false);
  const [reloadReview, setReloadReview] = useState(false);
  const actorId = workspace.actor?.id;
  const workspaceId = workspace.selectedWorkspace?.id;
  const role = workspace.selectedWorkspace?.role;
  const generation = workspace.generation;
  const current = () => {
    const now = workspace.current();
    return (
      alive.current &&
      now.status === "ready" &&
      now.actor?.id === actorId &&
      now.selectedWorkspace?.id === workspaceId &&
      now.selectedWorkspace?.role === role &&
      now.generation === generation
    );
  };
  const currentRef = useRef(current);
  currentRef.current = current;
  const owner = workspace.selectedWorkspace?.role === "owner";
  const dirty =
    !!name ||
    JSON.stringify(audienceItems(draft)) !==
      JSON.stringify(audienceItems(snapshot?.items ?? []));
  useLayoutEffect(() => {
    onStateChange?.({ dirty, pending: !!pending, busy });
  }, [onStateChange, dirty, pending, busy]);
  const reload = useCallback(async () => {
    if (!currentRef.current() || readFlight.current || writeFlight.current)
      return;
    readFlight.current = true;
    const ticket = ++sequence.current;
    setLoading(true);
    setError("");
    try {
      const value = checkedAudiences(
        await requestRef.current<AudienceSnapshot>(audiencesPath),
      );
      if (!currentRef.current() || ticket !== sequence.current) return;
      setSnapshot(value);
      setDraft(value.items);
      setName("");
      pendingRef.current = null;
      setPending(null);
      setConflicted(false);
      setReloadReview(false);
    } catch (cause) {
      if (currentRef.current() && ticket === sequence.current)
        setError(
          cause instanceof Error
            ? cause.message
            : "Audiences could not be loaded.",
        );
    } finally {
      if (currentRef.current() && ticket === sequence.current) {
        readFlight.current = false;
        setLoading(false);
      }
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    void reload();
    return () => {
      alive.current = false;
      sequence.current++;
      readFlight.current = false;
    };
  }, [reload]);
  const editable = () =>
    current() &&
    owner &&
    !!snapshot &&
    !readFlight.current &&
    !writeFlight.current &&
    !pendingRef.current &&
    !conflicted;
  const locked =
    !owner || !snapshot || loading || busy || !!pending || conflicted;
  const change = (update: (rows: StagedAudience[]) => StagedAudience[]) => {
    if (!editable()) return;
    setReloadReview(false);
    setError("");
    setDraft(update);
  };
  const move = (index: number, step: number) =>
    change((rows) => {
      const other = index + step;
      if (other < 0 || other >= rows.length) return rows;
      const next = [...rows];
      [next[index], next[other]] = [next[other], next[index]];
      return next.map((row, position) => ({ ...row, position }));
    });
  const save = async () => {
    if (
      !current() ||
      !owner ||
      !snapshot ||
      readFlight.current ||
      writeFlight.current ||
      conflicted ||
      name.trim()
    )
      return;
    let command = pendingRef.current;
    if (!command) {
      const names = draft.map((item) => item.name.normalize("NFKC").trim());
      if (names.some((value) => !value || value.length > 160)) {
        setError("Use a name of 1 to 160 characters for each audience.");
        return;
      }
      if (
        new Set(names.map((value) => value.toLowerCase())).size !== names.length
      ) {
        setError("Give each audience a different name before saving.");
        return;
      }
      const body = JSON.stringify({
        expectedSetVersion: snapshot.setVersion,
        items: audienceItems(draft),
      });
      if (new TextEncoder().encode(body).byteLength > 16_384) {
        setError(
          "The combined audience list is too large to save. Shorten the names or descriptions and try again.",
        );
        return;
      }
      command = { key: key(), body };
    }
    writeFlight.current = true;
    pendingRef.current = command;
    setPending(command);
    setBusy(true);
    setError("");
    setReloadReview(false);
    try {
      const result = checkedAudiences(
        await requestRef.current<AudienceSnapshot>(audiencesPath, {
          method: "PUT",
          body: command.body,
          headers: { "Idempotency-Key": command.key },
        }),
      );
      if (!current()) return;
      const expected = snapshot.setVersion + 1;
      if (result.setVersion < expected)
        throw Error("The saved audience version could not be confirmed.");
      pendingRef.current = null;
      setPending(null);
      // Exact receipt replay reads the current list, which can already
      // include a second owner's replacement. Keep the submitted edits visible.
      if (result.setVersion > expected) {
        setConflicted(true);
        return;
      }
      setSnapshot(result);
      setDraft(result.items);
      setConflicted(false);
      notify("Audiences saved");
    } catch (cause) {
      if (!current()) return;
      setError(
        cause instanceof Error
          ? cause.message
          : "Audiences could not be saved.",
      );
      if (
        cause instanceof ApiError &&
        cause.status >= 400 &&
        cause.status < 500 &&
        cause.status !== 408
      ) {
        pendingRef.current = null;
        setPending(null);
        setConflicted(![400, 413, 422].includes(cause.status));
      }
    } finally {
      if (current()) {
        writeFlight.current = false;
        setBusy(false);
      }
    }
  };
  return (
    <section className="surface section-space">
      <div className="split-heading">
        <h2>Audiences</h2>
        <div className="modal-actions">
          <Button
            disabled={locked}
            onClick={() => {
              if (!editable()) return;
              setDraft(snapshot?.items ?? []);
              setName("");
              setReloadReview(false);
            }}
          >
            Discard
          </Button>
          {owner && (
            <Button
              className="dark"
              disabled={
                !snapshot || loading || busy || conflicted || !!name.trim()
              }
              onClick={() => void save()}
            >
              {pending ? "Retry Done" : "Done"}
            </Button>
          )}
          <Button
            disabled={loading || busy}
            onClick={() => {
              if (!current() || readFlight.current || writeFlight.current)
                return;
              if (dirty || pending || conflicted) setReloadReview(true);
              else void reload();
            }}
          >
            Reload current audiences
          </Button>
        </div>
      </div>
      <p>
        Keep audience descriptions, order and edits together. Done saves the
        whole set atomically.
      </p>
      {error && <p role="alert">{error}</p>}
      {pending && !busy && (
        <p role="status">
          The save could not be confirmed. Retry Done sends the same staged
          request. The earlier save may still finish.
        </p>
      )}
      {conflicted && (
        <p role="status">
          The audience set changed. Review and reload current audiences before
          another save. Your staged edits remain here.
        </p>
      )}
      {reloadReview && (
        <section aria-label="Review audience reload">
          <p>Reload replaces your staged edits with current saved audiences.</p>
          {pending && (
            <p>
              The earlier save may still finish. Reload retires its exact retry
              after the current read succeeds.
            </p>
          )}
          <Button disabled={loading || busy} onClick={() => void reload()}>
            Confirm reload and replace edits
          </Button>
          <Button
            disabled={loading || busy}
            onClick={() => setReloadReview(false)}
          >
            Keep staged edits
          </Button>
        </section>
      )}
      {loading && <p role="status">Loading audiences…</p>}
      {draft.map((item, index) => (
        <div className="section-space" key={item.id || item.draftKey}>
          <label>
            Audience name
            <input
              aria-label="Audience name"
              maxLength={160}
              value={item.name}
              disabled={locked}
              onChange={(event) =>
                change((rows) =>
                  rows.map((row, i) =>
                    i === index ? { ...row, name: event.target.value } : row,
                  ),
                )
              }
            />
          </label>
          <label>
            Audience description
            <textarea
              aria-label="Audience description"
              maxLength={4000}
              value={item.description}
              disabled={locked}
              onChange={(event) =>
                change((rows) =>
                  rows.map((row, i) =>
                    i === index
                      ? { ...row, description: event.target.value }
                      : row,
                  ),
                )
              }
            />
          </label>
          <div className="inline">
            <Button
              disabled={locked || index === 0}
              onClick={() => move(index, -1)}
            >
              Move audience up
            </Button>
            <Button
              disabled={locked || index === draft.length - 1}
              onClick={() => move(index, 1)}
            >
              Move audience down
            </Button>
            <Button
              disabled={locked}
              onClick={() =>
                change((rows) => rows.filter((_, i) => i !== index))
              }
            >
              Remove
            </Button>
          </div>
        </div>
      ))}
      <form
        className="inline"
        onSubmit={(event) => {
          event.preventDefault();
          if (!editable() || draft.length >= 50 || !name.trim()) return;
          setDraft((rows) => [
            ...rows,
            {
              id: "",
              draftKey: key(),
              name: name.trim(),
              description: "",
              position: rows.length,
              version: 1,
            },
          ]);
          setName("");
          setReloadReview(false);
        }}
      >
        <input
          aria-label="New audience"
          value={name}
          disabled={locked || draft.length >= 50}
          onChange={(event) => {
            if (!editable()) return;
            setName(event.target.value);
            setReloadReview(false);
          }}
          placeholder="Add an audience"
          maxLength={160}
        />
        <Button type="submit" disabled={locked || draft.length >= 50}>
          Add
        </Button>
      </form>
      {name.trim() && <p>Add or clear the new audience before Done.</p>}
    </section>
  );
}

export function AudienceClient({
  notify,
  onStateChange,
}: {
  notify: (message: string) => void;
  onStateChange?: (state: AudienceEditState) => void;
}) {
  const workspace = useWorkspace();
  const scope = JSON.stringify([
    workspace.status,
    workspace.actor?.id,
    workspace.selectedWorkspace?.id,
    workspace.selectedWorkspace?.role,
    workspace.generation,
  ]);
  return (
    <WorkspaceUnavailableBoundary>
      {workspace.status === "ready" &&
      workspace.actor &&
      workspace.selectedWorkspace ? (
        <ConnectedAudiences
          key={scope}
          notify={notify}
          onStateChange={onStateChange}
        />
      ) : (
        <p role="status">Loading audiences…</p>
      )}
    </WorkspaceUnavailableBoundary>
  );
}

export function RadarClient({ notify }: { notify: (message: string) => void }) {
  return (
    <WorkspaceUnavailableBoundary>
      <CompetitorRadarClient notify={notify} />
    </WorkspaceUnavailableBoundary>
  );
}
