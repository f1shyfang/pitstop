"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  useWorkspace,
  type WorkspaceState,
} from "@/components/providers/workspace-provider";
import { Button, PageHeader, Pills } from "./ui";

type FeedbackKind = "Bug" | "Idea" | "Question";
type FeedbackDraft = {
  id: string;
  kind: FeedbackKind;
  text: string;
  updatedAt: string;
};
type FeedbackEnvelope = {
  version: 1;
  drafts: FeedbackDraft[];
};

const DRAFT_LIMIT = 20;
const TEXT_LIMIT = 4000;
const STORAGE_BYTE_LIMIT = 100 * 1024;
const STORAGE_VERSION = 1;
const FEEDBACK_KINDS: FeedbackKind[] = ["Bug", "Idea", "Question"];

const changelogText =
  "The workspace brings Home, Strategy, Studio, Radar and Brand together. " +
  "Available actions depend on each section's current access and setup. " +
  "Settings includes setup for social accounts you already own; supplier purchasing is deferred during the pilot.";

function scopeKey(state: WorkspaceState): string {
  return JSON.stringify([
    state.status,
    state.actor?.id ?? null,
    state.selectedWorkspace?.id ?? null,
    state.generation,
  ]);
}

function hasWorkspace(state: WorkspaceState): boolean {
  return (
    state.status === "ready" &&
    Boolean(state.actor?.id) &&
    Boolean(state.selectedWorkspace?.id)
  );
}

function storageKey(actorId: string, workspaceId: string): string {
  return `slowlane:feedback-drafts:v${STORAGE_VERSION}:${encodeURIComponent(actorId)}:${encodeURIComponent(workspaceId)}`;
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFeedbackDraft(value: unknown): value is FeedbackDraft {
  if (!isRecord(value)) return false;
  if (
    Object.keys(value).sort().join(",") !== "id,kind,text,updatedAt" ||
    typeof value.id !== "string" ||
    value.id.length < 16 ||
    value.id.length > 128 ||
    !FEEDBACK_KINDS.includes(value.kind as FeedbackKind) ||
    typeof value.text !== "string" ||
    value.text !== value.text.trim() ||
    value.text.length < 1 ||
    value.text.length > TEXT_LIMIT ||
    typeof value.updatedAt !== "string"
  )
    return false;
  const timestamp = Date.parse(value.updatedAt);
  return (
    Number.isFinite(timestamp) &&
    new Date(timestamp).toISOString() === value.updatedAt
  );
}

function parseEnvelope(raw: string): FeedbackEnvelope {
  if (byteLength(raw) > STORAGE_BYTE_LIMIT)
    throw new Error("Saved drafts are larger than the 100 KiB storage limit.");
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(
      "Saved drafts contain invalid data. Reset them to start again.",
    );
  }
  if (
    !isRecord(value) ||
    Object.keys(value).sort().join(",") !== "drafts,version" ||
    value.version !== STORAGE_VERSION ||
    !Array.isArray(value.drafts) ||
    value.drafts.length > DRAFT_LIMIT ||
    !value.drafts.every(isFeedbackDraft) ||
    new Set(value.drafts.map((draft) => (draft as FeedbackDraft).id)).size !==
      value.drafts.length
  )
    throw new Error(
      "Saved drafts have an unsupported or invalid format. Reset them to start again.",
    );
  return value as FeedbackEnvelope;
}

function newDraftId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10).join("")}`;
}

export function SupportPanel({
  notify,
}: {
  notify: (message: string) => void;
}) {
  const workspace = useWorkspace();
  const currentRef = useRef(workspace.current);
  currentRef.current = workspace.current;
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const currentScope = scopeKey(workspace);
  const scopedNotify = useCallback(
    (message: string) => {
      const current = currentRef.current();
      if (hasWorkspace(current) && scopeKey(current) === currentScope)
        notifyRef.current(message);
    },
    [currentScope],
  );

  return (
    <div className="narrow-page">
      <PageHeader
        title="Support"
        description="Open our support Discord or draft an email."
      />
      <section className="surface section-space">
        <h2 className="label">Contact support</h2>
        <div className="inline">
          <a className="button dark" href="https://discord.gg/aaAQ9VzQ6j">
            Open support Discord
          </a>
          <a className="button" href="mailto:hello@usefastlane.ai">
            Draft an email
          </a>
        </div>
        <p className="muted">hello@usefastlane.ai</p>
      </section>
      <section className="section-space">
        <SupportTabs notify={scopedNotify} />
      </section>
    </div>
  );
}

function SupportTabs({ notify }: { notify: (message: string) => void }) {
  const [tab, setTab] = useState("Feedback");
  return (
    <>
      <div className="section-space">
        <Pills
          items={["Feedback", "Changelog"]}
          value={tab}
          onChange={setTab}
        />
      </div>
      {tab === "Feedback" ? (
        <FeedbackSection notify={notify} />
      ) : (
        <section className="surface section-space">
          <h2>Welcome to the new Pitstop</h2>
          <p className="muted">24 October 2026</p>
          <p>
            This short release note describes the current workspace layout. It
            does not indicate that every connected service or action is ready.
          </p>
          <details>
            <summary>Read details</summary>
            <p>{changelogText}</p>
          </details>
        </section>
      )}
    </>
  );
}

function FeedbackSection({ notify }: { notify: (message: string) => void }) {
  const workspace = useWorkspace();
  if (workspace.status === "loading")
    return <p role="status">Loading account and workspace access…</p>;
  if (workspace.status === "signed_out")
    return (
      <section className="surface section-space">
        <h2 className="label">Sign in to save a feedback draft</h2>
        <Link href="/sign-in">Sign in</Link>
      </section>
    );
  if (workspace.status === "error")
    return (
      <section className="surface section-space" role="alert">
        <h2 className="label">Account and workspace access could not load.</h2>
        <button
          type="button"
          className="button"
          onClick={() => void workspace.refresh()}
        >
          Retry
        </button>
      </section>
    );
  if (!workspace.actor?.id || !workspace.selectedWorkspace?.id)
    return (
      <section className="surface section-space">
        <h2 className="label">Choose a workspace to save a feedback draft</h2>
        <Link href="/settings/workspaces">Open workspaces</Link>
      </section>
    );
  const editorScope = scopeKey(workspace);
  return (
    <DraftEditor
      key={editorScope}
      expectedScope={editorScope}
      storageKey={storageKey(
        workspace.actor.id,
        workspace.selectedWorkspace.id,
      )}
      notify={notify}
    />
  );
}

function DraftEditor({
  expectedScope,
  storageKey: key,
  notify,
}: {
  expectedScope: string;
  storageKey: string;
  notify: (message: string) => void;
}) {
  const workspace = useWorkspace();
  const currentRef = useRef(workspace.current);
  currentRef.current = workspace.current;
  const isCurrentScope = useCallback(() => {
    const current = currentRef.current();
    return hasWorkspace(current) && scopeKey(current) === expectedScope;
  }, [expectedScope]);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [drafts, setDrafts] = useState<FeedbackDraft[]>([]);
  const [editorOpen, setEditorOpen] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [kind, setKind] = useState<FeedbackKind>("Bug");
  const [text, setText] = useState("");
  const baseline = useRef<{ raw: string | null } | null>(null);
  const [storageChanged, setStorageChanged] = useState(false);
  const [editConflict, setEditConflict] = useState(false);

  const readDrafts = () => {
    if (!isCurrentScope()) return;
    let readCompleted = false;
    try {
      const raw = window.localStorage.getItem(key);
      readCompleted = true;
      if (!isCurrentScope()) return;
      baseline.current = { raw };
      const next = raw === null ? [] : parseEnvelope(raw).drafts;
      if (!isCurrentScope()) return;
      if (editingId) {
        const previous = drafts.find((draft) => draft.id === editingId);
        const current = next.find((draft) => draft.id === editingId);
        if (JSON.stringify(previous) !== JSON.stringify(current))
          setEditConflict(true);
      }
      setDrafts(next);
      setStorageChanged(false);
      setSaveError("");
      setLoadState("ready");
      setLoadError("");
    } catch (error) {
      if (!isCurrentScope()) return;
      if (loadState !== "ready") setLoadState("error");
      setStorageChanged(true);
      setLoadError(
        readCompleted && error instanceof Error
          ? error.message
          : "Saved drafts could not be read from this device.",
      );
    }
  };

  const readRef = useRef(readDrafts);
  readRef.current = readDrafts;
  useEffect(() => {
    // The keyed editor reads once; explicit reload preserves current edits.
    readRef.current();
  }, []);

  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if ((event.key === key || event.key === null) && isCurrentScope()) {
        if (!baseline.current || event.newValue !== baseline.current.raw)
          setStorageChanged(true);
      }
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [isCurrentScope, key]);

  const checkBaseline = (): boolean => {
    if (!isCurrentScope()) return false;
    try {
      const raw = window.localStorage.getItem(key);
      if (!isCurrentScope()) return false;
      if (!baseline.current || raw !== baseline.current.raw) {
        setStorageChanged(true);
        return false;
      }
      return true;
    } catch {
      if (isCurrentScope()) {
        setStorageChanged(true);
        setSaveError(
          "Saved drafts could not be checked on this device. Retry loading them before making changes.",
        );
      }
      return false;
    }
  };

  const persistDrafts = (next: FeedbackDraft[]): boolean => {
    if (!isCurrentScope()) return false;
    const serialized = JSON.stringify({
      version: STORAGE_VERSION,
      drafts: next,
    });
    if (byteLength(serialized) > STORAGE_BYTE_LIMIT) {
      setSaveError(
        "These drafts exceed the 100 KiB storage limit. Shorten a draft and try again.",
      );
      return false;
    }
    if (!checkBaseline()) return false;
    try {
      // This detects observed changes; localStorage does not provide atomic CAS.
      window.localStorage.setItem(key, serialized);
    } catch {
      if (isCurrentScope())
        setSaveError(
          "Feedback draft changes could not be saved on this device. Free storage space and try again.",
        );
      return false;
    }
    if (!isCurrentScope()) return false;
    baseline.current = { raw: serialized };
    setDrafts(next);
    setStorageChanged(false);
    setSaveError("");
    return true;
  };

  const save = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      !isCurrentScope() ||
      loadState !== "ready" ||
      storageChanged ||
      editConflict
    )
      return;
    const trimmed = text.trim();
    if (!trimmed || trimmed.length > TEXT_LIMIT) {
      setSaveError("Draft text must contain 1–4,000 trimmed characters.");
      return;
    }
    if (!editingId && drafts.length >= DRAFT_LIMIT) {
      setSaveError(
        "You can keep up to 20 drafts for this account and workspace.",
      );
      return;
    }
    const updatedAt = new Date().toISOString();
    const next = editingId
      ? drafts.map((draft) =>
          draft.id === editingId
            ? { ...draft, kind, text: trimmed, updatedAt }
            : draft,
        )
      : [...drafts, { id: newDraftId(), kind, text: trimmed, updatedAt }];
    if (!persistDrafts(next)) return;
    setText("");
    setEditingId(null);
    setEditorOpen(false);
    notify("Draft saved on this device. No message sent.");
  };

  const edit = (draft: FeedbackDraft) => {
    if (!isCurrentScope() || storageChanged || !checkBaseline()) return;
    setEditingId(draft.id);
    setEditConflict(false);
    setKind(draft.kind);
    setText(draft.text);
    setSaveError("");
    setEditorOpen(true);
  };

  const cancelEdit = () => {
    if (!isCurrentScope()) return;
    setEditingId(null);
    setEditConflict(false);
    setKind("Bug");
    setText("");
    setSaveError("");
    setEditorOpen(false);
  };

  const remove = (id: string) => {
    if (!isCurrentScope() || storageChanged) return;
    const next = drafts.filter((draft) => draft.id !== id);
    if (!persistDrafts(next)) return;
    if (editingId === id) {
      setEditingId(null);
      setText("");
      setKind("Bug");
      setEditorOpen(false);
    }
  };

  const reset = () => {
    if (!isCurrentScope() || !checkBaseline()) return;
    if (
      !window.confirm(
        "Reset saved feedback drafts for this account and workspace on this device?",
      ) ||
      !isCurrentScope() ||
      !checkBaseline()
    )
      return;
    try {
      window.localStorage.removeItem(key);
      if (!isCurrentScope()) return;
      baseline.current = { raw: null };
      setStorageChanged(false);
      setEditConflict(false);
      setDrafts([]);
      setLoadError("");
      setLoadState("ready");
      setSaveError("");
      // Reset applies to stored drafts only. Keep the editor as a new draft.
      setEditingId(null);
      setEditorOpen(true);
    } catch {
      if (isCurrentScope())
        setLoadError(
          "Saved drafts could not be reset. Try again after checking this device's storage.",
        );
    }
  };

  const validText = text.trim().length >= 1 && text.trim().length <= TEXT_LIMIT;
  const atDraftLimit = !editingId && drafts.length >= DRAFT_LIMIT;

  return (
    <section className="surface section-space">
      <h2 className="label">Feedback</h2>
      <p>
        Save a feedback draft on this device for this account and workspace.
        Nothing is sent.
      </p>
      <p className="muted">
        Keep up to 20 drafts, with 1–4,000 characters each and 100 KiB total.
      </p>
      {loadState === "loading" && <p role="status">Loading saved drafts…</p>}
      {(loadError || storageChanged) && (
        <div role="alert" className="inline-notice">
          <p>
            {loadError ||
              "Saved drafts changed on this device. Reload saved drafts before making changes. Your unsaved text is kept."}
          </p>
          <button type="button" className="button" onClick={readDrafts}>
            {loadState === "error" && !baseline.current
              ? "Retry loading saved drafts"
              : "Reload saved drafts"}
          </button>
          {loadError && (
            <button type="button" className="button" onClick={reset}>
              Reset drafts for this account and workspace
            </button>
          )}
        </div>
      )}
      {loadState === "ready" && (
        <>
          {drafts.map((draft) => (
            <article className="info-row" key={draft.id}>
              <div>
                <strong>{draft.kind}</strong>
                <p>{draft.text}</p>
                <small>
                  Updated{" "}
                  <time dateTime={draft.updatedAt}>
                    {new Date(draft.updatedAt).toLocaleString()}
                  </time>
                </small>
              </div>
              <div className="inline">
                <button
                  type="button"
                  className="button compact"
                  disabled={storageChanged || editConflict}
                  onClick={() => edit(draft)}
                >
                  Edit draft
                </button>
                <button
                  type="button"
                  className="button compact"
                  disabled={storageChanged || editConflict}
                  onClick={() => remove(draft.id)}
                >
                  Remove draft
                </button>
              </div>
            </article>
          ))}
          {!editorOpen && (
            <button
              type="button"
              className="button"
              disabled={
                drafts.length >= DRAFT_LIMIT || storageChanged || editConflict
              }
              onClick={() => {
                if (!isCurrentScope()) return;
                setEditingId(null);
                setKind("Bug");
                setText("");
                setSaveError("");
                setEditorOpen(true);
              }}
            >
              New draft
            </button>
          )}
          {drafts.length >= DRAFT_LIMIT && (
            <p role="status">
              You have 20 drafts. Edit or remove one to save another.
            </p>
          )}
          {saveError && (
            <p role="alert" className="inline-notice">
              {saveError}
            </p>
          )}
          {editConflict && (
            <div role="alert" className="inline-notice">
              <p>
                The draft you were editing changed or was removed. Your edits
                are kept. Review the saved drafts before choosing where to save
                them.
              </p>
              {drafts.some((draft) => draft.id === editingId) && (
                <Button
                  onClick={() => {
                    if (isCurrentScope() && !storageChanged && checkBaseline())
                      setEditConflict(false);
                  }}
                >
                  Apply my edits to the current saved draft
                </Button>
              )}
              <Button
                onClick={() => {
                  if (isCurrentScope() && !storageChanged && checkBaseline()) {
                    setEditingId(null);
                    setEditConflict(false);
                  }
                }}
              >
                Keep my edits as a new draft
              </Button>
            </div>
          )}
          {editorOpen && (
            <form onSubmit={save} className="section-space">
              <Pills
                items={FEEDBACK_KINDS}
                value={kind}
                onChange={(value) => {
                  if (
                    isCurrentScope() &&
                    FEEDBACK_KINDS.includes(value as FeedbackKind)
                  )
                    setKind(value as FeedbackKind);
                }}
              />
              <label htmlFor="feedback-draft-text">Feedback draft</label>
              <textarea
                id="feedback-draft-text"
                rows={7}
                maxLength={TEXT_LIMIT}
                value={text}
                aria-describedby="feedback-draft-limit"
                onChange={(event) => {
                  if (isCurrentScope()) {
                    setText(event.target.value);
                    setSaveError("");
                  }
                }}
              />
              <p id="feedback-draft-limit" className="muted">
                {text.trim().length}/{TEXT_LIMIT} characters
              </p>
              <div className="inline">
                <Button
                  type="submit"
                  className="dark"
                  disabled={
                    loadState !== "ready" ||
                    !validText ||
                    atDraftLimit ||
                    storageChanged ||
                    editConflict
                  }
                >
                  Save draft
                </Button>
                <Button type="button" onClick={cancelEdit}>
                  {editingId ? "Cancel edit" : "Cancel"}
                </Button>
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );
}
