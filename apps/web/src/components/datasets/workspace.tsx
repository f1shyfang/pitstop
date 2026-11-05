"use client";

import {
  type CorpusSummary,
  type Observation,
  type Patterns,
  type Permissions,
  permits,
  type Role,
} from "@repo/datasets";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import PostLibrary from "./post-library";
import DatasetRelay from "./relay";
import styles from "./workspace.module.css";

type Workspace = { id: string; name: string; role: Role; has_corpus?: boolean };
type Recording = {
  id: string;
  filename: string;
  upload_state: string;
  media_type?: string;
  permissions: Permissions;
  permission_version: number;
  generation: number;
  metadata: Record<string, unknown>;
  jobs?: Array<{
    id: string;
    stage: string;
    status: string;
    error?: { message: string };
  }>;
};
type Post = {
  id: string;
  revision_id: string;
  observed: Observation;
  patterns: Patterns | null;
  state: string;
  suspended: boolean;
  canonical_id?: string | null;
};
type Detail = Post & {
  evidence: Array<{
    id: string;
    recording_id: string;
    media_type?: string;
    frames: Array<{ id: string; timestampMs: number; key: string }>;
  }>;
  duplicates: Array<{
    id: string;
    left_id: string;
    right_id: string;
    state: string;
  }>;
  decisions: Array<{
    id: string;
    actor_id: string;
    action: string;
    reason: string;
    created_at: string;
  }>;
};
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch(`/api/datasets/${path}`, {
    method,
    headers:
      body !== undefined
        ? {
            "Content-Type": "application/json",
            "Idempotency-Key": crypto.randomUUID(),
          }
        : undefined,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok)
    throw new Error(result.error?.message ?? "Dataset request failed.");
  return result;
}
const emptyPatterns: Patterns = {
  hook: null,
  topic: null,
  niche: null,
  audience: null,
  tone: null,
  narrative: null,
  emotion: null,
  cta: null,
  format: null,
  persuasion: null,
  explanation: "",
};
type DatasetWorkspaceProps = {
  initialView?: "library" | "search" | "relay";
  preferredWorkspace?: string;
};

export default function DatasetWorkspace(props: DatasetWorkspaceProps) {
  const identity = useWorkspace();
  if (identity.status !== "ready" || !identity.actor)
    return (
      <main className={styles.page}>
        <h1>Post library</h1>
        <p role="status">
          {identity.status === "loading"
            ? "Loading your workspace identity…"
            : "Sign in and initialize your workspace to browse the post library."}
        </p>
        <Link href="/home">Open workspace</Link>
      </main>
    );
  return <DatasetWorkspaceContents key={identity.actor.id} {...props} />;
}

function DatasetWorkspaceContents({
  initialView = "library",
  preferredWorkspace,
}: DatasetWorkspaceProps) {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]),
    [workspace, setWorkspace] = useState("");
  const [tab, setTab] = useState<string>(initialView),
    [recordings, setRecordings] = useState<Recording[]>([]),
    [posts, setPosts] = useState<Post[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null),
    [selectedRecording, setSelectedRecording] = useState<Recording | null>(
      null,
    );
  const [edit, setEdit] = useState<Observation | null>(null),
    [patterns, setPatterns] = useState<Patterns>(emptyPatterns),
    [reason, setReason] = useState("");
  const [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [query, setQuery] = useState(""),
    [mode, setMode] = useState("keyword"),
    [platform, setPlatform] = useState("");
  const [file, setFile] = useState<File | null>(null),
    [declaration, setDeclaration] = useState("");
  const [exports, setExports] = useState<
      Array<{ id: string; status: string; format: string }>
    >([]),
    [nextCursor, setNextCursor] = useState<string | null>(null);
  const [corpora, setCorpora] = useState<CorpusSummary[]>([]);
  const [loadingWorkspaces, setLoadingWorkspaces] = useState(true);
  const active = workspaces.find((w) => w.id === workspace);
  const unsaved = Boolean(
    detail &&
      (JSON.stringify(edit) !== JSON.stringify(detail.observed) ||
        JSON.stringify(patterns) !==
          JSON.stringify(detail.patterns ?? emptyPatterns)),
  );
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Operation failed.");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    let live = true;
    setLoadingWorkspaces(true);
    api<{ items: Workspace[] }>("workspaces")
      .then((r) => {
        if (live) {
          setWorkspaces(r.items);
          setWorkspace(
            r.items.find((w) => w.id === preferredWorkspace)?.id ??
              r.items.find((w) => w.has_corpus)?.id ??
              r.items[0]?.id ??
              "",
          );
        }
      })
      .catch((e) => {
        if (live) setError(e.message);
      })
      .finally(() => {
        if (live) setLoadingWorkspaces(false);
      });
    return () => {
      live = false;
    };
  }, [preferredWorkspace]);
  useEffect(() => {
    if (!workspace) return;
    let live = true;
    let inFlight = false;
    setDetail(null);
    setSelectedRecording(null);
    setPosts([]);
    setRecordings([]);
    setNextCursor(null);
    setCorpora([]);
    const load = async () => {
      if (!live || inFlight || document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        const w = workspaces.find((w) => w.id === workspace);
        if (!w) return;
        const library = await api<{ items: CorpusSummary[] }>(
          `corpora?workspaceId=${workspace}`,
        );
        if (live) setCorpora(library.items);
        if (!live) return;
        if (tab === "recordings" || tab === "review") {
          if (!permits(w.role, "curator")) return;
          const kind = tab === "review" ? "posts" : "recordings";
          const result = await api<{
            items: Recording[] & Post[];
            nextCursor: string | null;
          }>(`${kind}?workspaceId=${workspace}`);
          if (live) {
            if (kind === "posts") setPosts(result.items);
            else setRecordings(result.items);
            setNextCursor(result.nextCursor);
          }
        } else if (tab === "exports") {
          const r = await api<{
            items: Array<{ id: string; status: string; format: string }>;
          }>(`exports?workspaceId=${workspace}`);
          if (live) setExports(r.items);
        }
      } catch (e) {
        if (live)
          setError(e instanceof Error ? e.message : "Unable to load dataset.");
      } finally {
        inFlight = false;
      }
    };
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [workspace, tab, workspaces]);
  async function openPost(id: string) {
    const d = await api<Detail>(`posts/${id}`);
    setDetail(d);
    setEdit(d.observed);
    setPatterns(d.patterns ?? emptyPatterns);
    setReason("");
  }
  async function loadMore() {
    const kind = tab === "review" ? "posts" : "recordings";
    const r = await api<{
      items: Recording[] & Post[];
      nextCursor: string | null;
    }>(
      `${kind}?workspaceId=${workspace}&cursor=${encodeURIComponent(nextCursor ?? "")}`,
    );
    if (kind === "posts") setPosts((p) => [...p, ...r.items]);
    else setRecordings((p) => [...p, ...r.items]);
    setNextCursor(r.nextCursor);
  }
  async function upload(record: Recording) {
    if (!file || file.name !== record.filename)
      throw new Error(
        "Choose the original recording file again before uploading.",
      );
    const signed = await api<{ uploadUrl: string }>(
      `recordings/${record.id}/upload-url`,
      "POST",
    );
    const sent = await fetch(signed.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": file.type || "video/mp4" },
      body: file,
    });
    if (!sent.ok)
      throw new Error(
        "Upload failed. Check the file size and storage configuration.",
      );
    await api(`recordings/${record.id}/complete`, "POST");
    setNotice("Upload complete. Background validation is queued.");
    setSelectedRecording(await api(`recordings/${record.id}`));
  }
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <Link href="/studio/library">← Back to Pitstop</Link>
          <p className={styles.eyebrow}>CREATIVE INTELLIGENCE</p>
          <h1>Post library</h1>
          <p>
            Find useful examples and shape an original post for your company.
          </p>
        </div>
        <label>
          Workspace
          <select
            value={workspace}
            onChange={(e) => setWorkspace(e.target.value)}
          >
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name} · {w.role}
              </option>
            ))}
          </select>
        </label>
      </header>
      {error && (
        <div className={styles.error} role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className={styles.notice} role="status">
          {notice}
        </div>
      )}
      {loadingWorkspaces && <p role="status">Loading your post library…</p>}
      {!loadingWorkspaces && !workspaces.length && !error && (
        <section className={styles.card}>
          <h2>No dataset workspace yet</h2>
          <p>
            Ask your administrator to provision your dataset workspace and
            membership. The demo workspace selector does not grant dataset
            access.
          </p>
        </section>
      )}
      {active && (
        <>
          <nav className={styles.tabs} aria-label="Dataset views">
            {[
              ...(permits(active.role, "curator")
                ? ["recordings", "review"]
                : []),
              "library",
              "search",
              "relay",
              "exports",
            ].map((t) => (
              <button
                key={t}
                type="button"
                aria-current={tab === t ? "page" : undefined}
                onClick={() => {
                  setTab(t);
                  setError("");
                  const params = new URLSearchParams(window.location.search);
                  params.set("view", t);
                  params.set("workspace", workspace);
                  window.history.replaceState(
                    null,
                    "",
                    `${window.location.pathname}?${params}`,
                  );
                }}
              >
                {t === "relay"
                  ? "Ask Guido"
                  : t === "library"
                    ? "Classifications & posts"
                    : t === "search"
                      ? "Advanced search"
                      : t[0].toUpperCase() + t.slice(1)}
              </button>
            ))}
          </nav>
          {corpora.map((corpus) => (
            <p key={corpus.sourceId} className={styles.notice} role="status">
              {corpus.eligible.toLocaleString()} posts available to Guido ·{" "}
              {corpus.indexed.toLocaleString()} indexed ·{" "}
              {corpus.imported.toLocaleString()} imported ·{" "}
              {Math.max(0, corpus.callLimit - corpus.callsUsed)} AI calls
              remaining. Source posts and extraction remain unverified.
            </p>
          ))}
          {busy && <p role="status">Working…</p>}
          {tab === "library" && (
            <PostLibrary
              key={workspace}
              workspaceId={workspace}
              membershipRole={active.role}
            />
          )}
          {tab === "relay" && (
            <DatasetRelay key={workspace} workspaceId={workspace} />
          )}
          {tab === "recordings" && permits(active.role, "curator") && (
            <div className={styles.grid}>
              <section className={styles.card}>
                <h2>Add a recording</h2>
                <p>
                  MP4 or MOV · up to 1 GiB · 30 minutes · 3840 × 2160.
                  Recordings stay private.
                </p>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run(async () => {
                      if (!file) throw new Error("Choose a recording.");
                      const r = await api<{ id: string }>(
                        "recordings",
                        "POST",
                        {
                          workspaceId: workspace,
                          filename: file.name,
                          bytes: file.size,
                          mediaType: file.name.toLowerCase().endsWith(".mov")
                            ? "video/quicktime"
                            : "video/mp4",
                          declaration,
                        },
                      );
                      setSelectedRecording(await api(`recordings/${r.id}`));
                      setNotice(
                        "Recording registered. An administrator must approve storage/review permission before upload.",
                      );
                    });
                  }}
                >
                  <label>
                    Recording
                    <input
                      type="file"
                      accept="video/mp4,video/quicktime,.mp4,.mov"
                      required
                      onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                    />
                  </label>
                  <label>
                    Source and permitted uses
                    <textarea
                      minLength={10}
                      maxLength={4000}
                      required
                      value={declaration}
                      onChange={(e) => setDeclaration(e.target.value)}
                      placeholder="Describe where this recording came from and your permission to process it."
                    />
                  </label>
                  <button type="submit" disabled={busy || !file}>
                    Register recording
                  </button>
                </form>
                <h2>Recordings</h2>
                {recordings.length === 0 && <p>No recordings yet.</p>}
                {recordings.map((r) => (
                  <button
                    className={styles.row}
                    key={r.id}
                    type="button"
                    onClick={() =>
                      void run(async () =>
                        setSelectedRecording(await api(`recordings/${r.id}`)),
                      )
                    }
                  >
                    <strong>{r.filename}</strong>
                    <span>{r.upload_state}</span>
                  </button>
                ))}
                {nextCursor && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run(loadMore)}
                  >
                    Load more
                  </button>
                )}
              </section>
              {selectedRecording && (
                <section className={styles.card}>
                  <h2>{selectedRecording.filename}</h2>
                  <p>Upload: {selectedRecording.upload_state}</p>
                  <p>
                    Storage/review:{" "}
                    {selectedRecording.permissions.internalReview} · AI
                    processing: {selectedRecording.permissions.externalModel} ·
                    Reuse: {selectedRecording.permissions.downstreamUse}
                  </p>
                  {active.role === "administrator" && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const data = new FormData(e.currentTarget);
                        void run(async () => {
                          await api(
                            `recordings/${selectedRecording.id}/permissions`,
                            "PUT",
                            {
                              expectedVersion:
                                selectedRecording.permission_version,
                              permissions: {
                                internalReview: data.get("internal"),
                                externalModel: data.get("external"),
                                downstreamUse: data.get("reuse"),
                              },
                              reason: data.get("rightsReason"),
                            },
                          );
                          setSelectedRecording(
                            await api(`recordings/${selectedRecording.id}`),
                          );
                        });
                      }}
                    >
                      <h3>Review permitted uses</h3>
                      {[
                        [
                          "internal",
                          "Storage and internal review",
                          selectedRecording.permissions.internalReview,
                        ],
                        [
                          "external",
                          "External AI processing",
                          selectedRecording.permissions.externalModel,
                        ],
                        [
                          "reuse",
                          "Example reuse and export",
                          selectedRecording.permissions.downstreamUse,
                        ],
                      ].map(([name, label, value]) => (
                        <label
                          key={`${selectedRecording.permission_version}-${name}`}
                        >
                          {label}
                          <select name={name} defaultValue={value}>
                            {["unknown", "allowed", "denied"].map((v) => (
                              <option key={v}>{v}</option>
                            ))}
                          </select>
                        </label>
                      ))}
                      <label>
                        Decision reason
                        <input name="rightsReason" required />
                      </label>
                      <button type="submit" disabled={busy}>
                        Save permissions
                      </button>
                    </form>
                  )}
                  {selectedRecording.upload_state === "initiated" && (
                    <button
                      type="button"
                      disabled={
                        busy ||
                        selectedRecording.permissions.internalReview !==
                          "allowed"
                      }
                      onClick={() => void run(() => upload(selectedRecording))}
                    >
                      Upload selected file and queue processing
                    </button>
                  )}
                  <h3>Processing</h3>
                  <button
                    type="button"
                    onClick={() =>
                      void run(async () =>
                        setSelectedRecording(
                          await api(`recordings/${selectedRecording.id}`),
                        ),
                      )
                    }
                  >
                    Refresh status
                  </button>
                  {selectedRecording.jobs?.map((j) => (
                    <div className={styles.row} key={j.id}>
                      <strong>{j.stage}</strong>
                      <span>{j.status}</span>
                      {j.error && <p>{j.error.message}</p>}
                    </div>
                  ))}
                  {selectedRecording.upload_state !== "initiated" &&
                    selectedRecording.media_type !== "application/x-ndjson" && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const data = new FormData(e.currentTarget);
                          void run(async () => {
                            await api(
                              `recordings/${selectedRecording.id}/reprocess`,
                              "POST",
                              {
                                expectedGeneration:
                                  selectedRecording.generation,
                                stage: data.get("stage"),
                              },
                            );
                            setSelectedRecording(
                              await api(`recordings/${selectedRecording.id}`),
                            );
                          });
                        }}
                      >
                        <label>
                          Restart from
                          <select name="stage">
                            <option>validate</option>
                            <option>sample</option>
                            <option>extract</option>
                            <option>classify</option>
                          </select>
                        </label>
                        <p>
                          Reprocessing suspends affected records until reviewed
                          again.
                        </p>
                        <button type="submit" disabled={busy}>
                          Reprocess
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              await api(
                                `recordings/${selectedRecording.id}/cancel`,
                                "POST",
                                {
                                  expectedGeneration:
                                    selectedRecording.generation,
                                },
                              );
                              setSelectedRecording(
                                await api(`recordings/${selectedRecording.id}`),
                              );
                            })
                          }
                        >
                          Cancel processing
                        </button>
                      </form>
                    )}
                  {active.role === "administrator" && (
                    <button
                      type="button"
                      className={styles.danger}
                      disabled={busy}
                      onClick={() => {
                        if (
                          confirm(
                            "Delete this recording and its evidence? Dependent posts will become unavailable.",
                          )
                        )
                          void run(async () => {
                            await api(
                              `recordings/${selectedRecording.id}`,
                              "DELETE",
                            );
                            setSelectedRecording(null);
                            setNotice(
                              "Recording access revoked. Cleanup queued.",
                            );
                          });
                      }}
                    >
                      Delete recording
                    </button>
                  )}
                </section>
              )}
            </div>
          )}
          {tab === "review" && (
            <div className={styles.grid}>
              <section className={styles.card}>
                <h2>Review queue</h2>
                {posts.length === 0 && <p>No extracted posts yet.</p>}
                {posts.map((p) => (
                  <button
                    type="button"
                    className={styles.row}
                    key={p.id}
                    onClick={() => void run(() => openPost(p.id))}
                  >
                    <strong>
                      {p.observed.author ?? "Unknown author"} ·{" "}
                      {p.observed.platform}
                    </strong>
                    <span>
                      {p.state} · {p.observed.completeness}
                      {p.suspended ? " · suspended" : ""}
                    </span>
                    <p>{p.observed.body?.slice(0, 150) ?? "Unreadable text"}</p>
                  </button>
                ))}
                {nextCursor && (
                  <button type="button" onClick={() => void run(loadMore)}>
                    Load more
                  </button>
                )}
              </section>
              {detail && edit && (
                <section className={styles.card}>
                  <h2>Review extracted post</h2>
                  <p>
                    {detail.state} · {edit.completeness}. Save corrections
                    before approving.
                  </p>
                  <p>
                    {edit.platform} · {edit.postType} · Media: {edit.mediaType}
                  </p>
                  <p>
                    Extraction confidence is an uncalibrated estimate:{" "}
                    {edit.evidence
                      .map((e) =>
                        e.confidence === null
                          ? "unknown"
                          : `${Math.round(e.confidence * 100)}%`,
                      )
                      .join(", ")}
                  </p>
                  {unsaved && (
                    <p role="status">
                      Unsaved changes. Save corrections before making a review
                      decision.
                    </p>
                  )}
                  {detail.evidence.map((e) => (
                    <div key={e.id}>
                      {e.media_type === "application/x-ndjson" ? (
                        <a
                          href={`/api/datasets/recordings/${e.recording_id}/evidence`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          View original imported JSONL and provenance
                        </a>
                      ) : (
                        <video
                          controls
                          preload="metadata"
                          src={`/api/datasets/recordings/${e.recording_id}/evidence#t=${(e.frames[0]?.timestampMs ?? 0) / 1000}`}
                        >
                          <track kind="captions" />
                        </video>
                      )}
                      <div className={styles.frames}>
                        {e.frames
                          .filter(
                            (f, i, a) =>
                              a.findIndex((x) => x.id === f.id) === i,
                          )
                          .slice(0, 6)
                          .map((f) => (
                            <a
                              key={f.id}
                              target="_blank"
                              rel="noreferrer"
                              href={`/api/datasets/recordings/${e.recording_id}/evidence?frameId=${f.id}`}
                            >
                              Frame at {(f.timestampMs / 1000).toFixed(1)}s
                            </a>
                          ))}
                      </div>
                    </div>
                  ))}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void run(async () => {
                        await api(`posts/${detail.id}`, "PATCH", {
                          expectedRevision: detail.revision_id,
                          observed: edit,
                          patterns,
                        });
                        await openPost(detail.id);
                        setNotice("Corrections saved. Approval required.");
                      });
                    }}
                  >
                    <label>
                      Author
                      <input
                        value={edit.author ?? ""}
                        onChange={(e) =>
                          setEdit({ ...edit, author: e.target.value || null })
                        }
                      />
                    </label>
                    <label>
                      Handle
                      <input
                        value={edit.handle ?? ""}
                        onChange={(e) =>
                          setEdit({ ...edit, handle: e.target.value || null })
                        }
                      />
                    </label>
                    <label>
                      Post body
                      <textarea
                        className={styles.body}
                        value={edit.body ?? ""}
                        onChange={(e) =>
                          setEdit({ ...edit, body: e.target.value || null })
                        }
                      />
                    </label>
                    <label>
                      Body completeness
                      <select
                        value={edit.completeness}
                        onChange={(e) =>
                          setEdit({
                            ...edit,
                            completeness: e.target
                              .value as Observation["completeness"],
                          })
                        }
                      >
                        {["complete", "partial", "unreadable"].map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                    </label>
                    <p>{edit.incompleteReasons.join(" · ")}</p>
                    <h3>Observed engagement</h3>
                    {edit.metrics.length === 0 && (
                      <p>No visible engagement values.</p>
                    )}
                    {edit.metrics.map((m, i) => (
                      <label key={m.kind}>
                        {m.kind} · {m.precision}
                        <input
                          value={m.raw}
                          onChange={(e) =>
                            setEdit({
                              ...edit,
                              metrics: edit.metrics.map((x, j) =>
                                j === i
                                  ? {
                                      ...x,
                                      raw: e.target.value,
                                      value: null,
                                      precision: "unknown",
                                    }
                                  : x,
                              ),
                            })
                          }
                        />
                      </label>
                    ))}
                    <h3>Creative patterns</h3>
                    <p>
                      Interpretations for review; these do not verify the
                      author's claims.
                    </p>
                    {Object.keys(emptyPatterns).map((key) => (
                      <label key={key}>
                        {key}
                        <input
                          value={patterns[key as keyof Patterns] ?? ""}
                          onChange={(e) =>
                            setPatterns({
                              ...patterns,
                              [key]:
                                e.target.value ||
                                (key === "explanation" ? "" : null),
                            })
                          }
                        />
                      </label>
                    ))}
                    <button type="submit" disabled={busy}>
                      Save corrections
                    </button>
                  </form>
                  {detail.duplicates
                    .filter((d) => d.state === "open")
                    .map((d) => (
                      <div key={d.id} className={styles.notice}>
                        <p>
                          Possible duplicate. Compare both sources before
                          deciding.
                        </p>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void run(() =>
                              openPost(
                                d.left_id === detail.id
                                  ? d.right_id
                                  : d.left_id,
                              ),
                            )
                          }
                        >
                          Inspect other post
                        </button>
                        {permits(active.role, "reviewer") &&
                          ["distinct", "merge"].map((decision) => (
                            <button
                              type="button"
                              key={decision}
                              disabled={busy || !reason.trim()}
                              onClick={() =>
                                void run(async () => {
                                  const other = await api<Detail>(
                                    `posts/${d.left_id === detail.id ? d.right_id : d.left_id}`,
                                  );
                                  await api(
                                    `duplicate-candidates/${d.id}/resolve`,
                                    "POST",
                                    {
                                      decision,
                                      canonicalPostId:
                                        decision === "merge"
                                          ? detail.id
                                          : undefined,
                                      expectedLeftRevision:
                                        d.left_id === detail.id
                                          ? detail.revision_id
                                          : other.revision_id,
                                      expectedRightRevision:
                                        d.right_id === detail.id
                                          ? detail.revision_id
                                          : other.revision_id,
                                      reason,
                                    },
                                  );
                                  await openPost(detail.id);
                                })
                              }
                            >
                              {decision === "merge"
                                ? "Merge into this post"
                                : "Mark distinct"}
                            </button>
                          ))}
                      </div>
                    ))}
                  {permits(active.role, "reviewer") && (
                    <>
                      <label>
                        Review reason
                        <input
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                          placeholder="Required for rejection, partial approval or restoration"
                        />
                      </label>
                      <div className={styles.actions}>
                        {[
                          "approve",
                          "reject",
                          "reopen",
                          ...(detail.suspended ? ["restore"] : []),
                        ].map((action) => (
                          <button
                            type="button"
                            key={action}
                            disabled={busy || unsaved}
                            onClick={() =>
                              void run(async () => {
                                await api(`posts/${detail.id}/review`, "POST", {
                                  expectedRevision: detail.revision_id,
                                  action,
                                  reason,
                                });
                                await openPost(detail.id);
                                setNotice("Review decision saved.");
                              })
                            }
                          >
                            {action}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                  <h3>History</h3>
                  {detail.decisions.map((d) => (
                    <p key={d.id}>
                      {d.action} · {d.actor_id} · {d.reason}
                    </p>
                  ))}
                </section>
              )}
            </div>
          )}
          {tab === "search" && (
            <section className={styles.card}>
              <h2>Approved inspiration</h2>
              <p>
                Complete, approved and permitted records only. Results are
                creative examples, not verified brand facts.
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(async () => {
                    const r = await api<{ items: Post[] }>("search", "POST", {
                      workspaceId: workspace,
                      query,
                      mode,
                      filters: platform ? { platform } : {},
                    });
                    setPosts(r.items);
                  });
                }}
              >
                <label>
                  Search
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </label>
                <div className={styles.actions}>
                  <label>
                    Method
                    <select
                      value={mode}
                      onChange={(e) => setMode(e.target.value)}
                    >
                      <option value="keyword">Keyword</option>
                      <option value="semantic">Semantic</option>
                      <option value="hybrid">Hybrid</option>
                    </select>
                  </label>
                  <label>
                    Platform
                    <select
                      value={platform}
                      onChange={(e) => setPlatform(e.target.value)}
                    >
                      <option value="">All platforms</option>
                      <option value="linkedin">LinkedIn</option>
                      <option value="x">X</option>
                    </select>
                  </label>
                </div>
                <button type="submit" disabled={busy}>
                  Search
                </button>
              </form>
              {posts.map((p) => (
                <article className={styles.result} key={p.id}>
                  <p>
                    {p.observed.platform} ·{" "}
                    {p.observed.author ?? "Unknown author"}
                  </p>
                  <p className={styles.postBody}>{p.observed.body}</p>
                  <p>{p.patterns?.explanation}</p>
                  <small>
                    Post {p.id} · Revision {p.revision_id}
                  </small>
                </article>
              ))}
            </section>
          )}
          {tab === "exports" && (
            <section className={styles.card}>
              <h2>Dataset exports</h2>
              <p>
                Exports contain eligible approved records. New access is blocked
                if permissions or the dataset change; previously downloaded
                copies cannot be recalled.
              </p>
              <div className={styles.actions}>
                {["jsonl", "csv"].map((format) => (
                  <button
                    type="button"
                    key={format}
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await api("exports", "POST", {
                          workspaceId: workspace,
                          format,
                          filters: {},
                        });
                        setNotice(
                          "Export queued. This list refreshes automatically.",
                        );
                      })
                    }
                  >
                    Create {format.toUpperCase()}
                  </button>
                ))}
              </div>
              {exports.map((e) => (
                <div className={styles.row} key={e.id}>
                  <strong>{e.format.toUpperCase()}</strong>
                  <span>{e.status}</span>
                  {e.status === "ready" && (
                    <a href={`/api/datasets/exports/${e.id}/download`}>
                      Download
                    </a>
                  )}
                </div>
              ))}
            </section>
          )}
        </>
      )}
    </main>
  );
}
