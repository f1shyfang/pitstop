"use client";

import { useAuth } from "@clerk/nextjs";
import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import { UploadArea } from "@/components/fastlane/app";
import { Button, Modal, PageHeader } from "@/components/fastlane/ui";
import type {
  Persona,
  PersonaAttributes,
} from "../application/persona-service";
import {
  type CreativeMediaRecord,
  type CreativeWorkspaceApi,
  uploadCreativeMedia,
  useWorkspace,
  useWorkspaceApi,
  workspaceScopeKey,
} from "../client/workspace-client";

const base = "/api/workspaces/:workspaceId/creative";
const message = (cause: unknown) =>
  cause instanceof Error ? cause.message : "Persona access is unavailable.";
type ImageRef = { id: string; version: number };
type PersonaChange = { persona: Persona } | { archivedId: string };

type PersonaReceipt = { persona: Persona | null; revision: number };

function mergeConfirmed(
  rows: Persona[],
  confirmed: Map<string, PersonaReceipt>,
  receivedAfter = Number.POSITIVE_INFINITY,
) {
  const merged = new Map(rows.map((row) => [row.id, row]));
  for (const [id, receipt] of confirmed) {
    const listed = merged.get(id);
    if (!receipt.persona) merged.delete(id);
    else if (
      (listed && listed.version <= receipt.persona.version) ||
      (!listed && receipt.revision > receivedAfter)
    )
      merged.set(id, receipt.persona);
  }
  return [...merged.values()];
}

const readyImage = (row: CreativeMediaRecord) =>
  row.status === "ready" &&
  row.mediaType === "image" &&
  Number.isSafeInteger(row.version) &&
  row.version > 0;

/** Persona state is owned by one authenticated workspace/session generation. */
export function PersonaWorkspace({
  notify,
}: {
  notify: (message: string) => void;
}) {
  const workspace = useWorkspace();
  const auth = useAuth();
  const api = useWorkspaceApi();
  if (
    workspace.status !== "ready" ||
    !workspace.id ||
    !auth.isLoaded ||
    !auth.isSignedIn ||
    !auth.sessionId
  )
    return null;
  return (
    <Personas
      key={JSON.stringify([workspaceScopeKey(workspace), auth.sessionId])}
      api={api}
      workspaceId={workspace.id}
      notify={notify}
    />
  );
}

function Personas({
  api,
  workspaceId,
  notify,
}: {
  api: CreativeWorkspaceApi;
  workspaceId: string;
  notify: (message: string) => void;
}) {
  const [rows, setRows] = useState<Persona[]>([]);
  // Receipts supply version floors and tombstones, not permanent list membership.
  // Only receipts arriving after a list request can add IDs omitted by that reply.
  const confirmed = useRef(new Map<string, PersonaReceipt>());
  const receiptRevision = useRef(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [retryCursor, setRetryCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const alive = useRef(true),
    sequence = useRef(0),
    reading = useRef(false),
    seen = useRef(new Set<string>());
  const current = useCallback(
    () => alive.current && api.isCurrent?.() !== false,
    [api],
  );
  const reconcile = useCallback(
    (change: PersonaChange) => {
      if (!current()) return null;
      const id = "archivedId" in change ? change.archivedId : change.persona.id;
      const known = confirmed.current.get(id);
      if ("archivedId" in change) {
        confirmed.current.set(id, {
          persona: null,
          revision: ++receiptRevision.current,
        });
      } else if (
        !known ||
        (known.persona && known.persona.version <= change.persona.version)
      ) {
        confirmed.current.set(id, {
          persona: change.persona,
          revision: ++receiptRevision.current,
        });
      }
      const receipt = confirmed.current.get(id);
      setRows((previous) =>
        mergeConfirmed(
          receipt?.persona && !previous.some((row) => row.id === id)
            ? [...previous, receipt.persona]
            : previous,
          confirmed.current,
        ),
      );
      return receipt?.persona ?? null;
    },
    [current],
  );
  const load = useCallback(
    async (next: string | null = null) => {
      if (!current() || (next && reading.current)) return;
      reading.current = true;
      const attempt = ++sequence.current;
      const receiptsAtStart = receiptRevision.current;
      setLoading(true);
      setError("");
      setRetryCursor(next);
      if (!next) seen.current.clear();
      try {
        const query = new URLSearchParams({ limit: "100" });
        if (next) query.set("cursor", next);
        const result = await api.request<{
          personas: Persona[];
          nextCursor?: string | null;
        }>(`${base}/personas?${query}`);
        if (!current() || attempt !== sequence.current) return;
        if (
          result.nextCursor &&
          (result.nextCursor === next || seen.current.has(result.nextCursor))
        )
          throw Error(
            "The persona list returned a repeated cursor. Refresh the list.",
          );
        if (next) seen.current.add(next);
        for (const row of result.personas) {
          const known = confirmed.current.get(row.id);
          if (
            !known ||
            (known.persona &&
              (row.version > known.persona.version ||
                (row.version === known.persona.version &&
                  known.revision <= receiptsAtStart)))
          )
            confirmed.current.set(row.id, {
              revision: known?.revision ?? 0,
              persona: row,
            });
        }
        setRows((previous) =>
          mergeConfirmed(
            [
              ...new Map(
                [...(next ? previous : []), ...result.personas].map((row) => [
                  row.id,
                  row,
                ]),
              ).values(),
            ],
            confirmed.current,
            receiptsAtStart,
          ),
        );
        setCursor(result.nextCursor ?? null);
      } catch (cause) {
        if (current() && attempt === sequence.current) setError(message(cause));
      } finally {
        if (attempt === sequence.current) reading.current = false;
        if (current() && attempt === sequence.current) setLoading(false);
      }
    },
    [api, current],
  );
  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
      sequence.current++;
    };
  }, [load]);
  return (
    <>
      <PageHeader
        title="Influencers"
        description="Saved persona profiles and private, reviewed base images."
      >
        <Button disabled={editing !== null} onClick={() => setEditing("new")}>
          New influencer
        </Button>
      </PageHeader>
      <p>
        Generated base creation and training are unavailable. Reviewing an image
        does not train a model.
      </p>
      <Button disabled={loading} onClick={() => void load()}>
        Refresh personas
      </Button>
      {loading && <p role="status">Loading workspace personas…</p>}
      {error && (
        <div role="alert">
          {error}
          <Button disabled={loading} onClick={() => void load(retryCursor)}>
            Retry personas
          </Button>
        </div>
      )}
      {!loading && !error && rows.length === 0 && <p>No saved personas</p>}
      <div className="list-surface">
        {rows.map((row) => (
          <div className="info-row" key={row.id}>
            <div>
              <strong>{row.name}</strong>
              <p>
                Version {row.version} ·{" "}
                {row.baseReviewedAt ? "Base reviewed" : "Base review required"}
              </p>
            </div>
            <Button
              disabled={editing !== null}
              onClick={() => setEditing(row.id)}
            >
              Open persona {row.name}
            </Button>
          </div>
        ))}
      </div>
      {cursor && (
        <Button disabled={loading || !!error} onClick={() => void load(cursor)}>
          Load more personas
        </Button>
      )}
      {editing && (
        <PersonaEditor
          key={editing}
          id={editing === "new" ? undefined : editing}
          api={api}
          workspaceId={workspaceId}
          onClose={() => setEditing(null)}
          latest={confirmed.current}
          onReconciled={reconcile}
          onSaved={() => {
            void load();
          }}
          notify={notify}
        />
      )}
    </>
  );
}

function PersonaEditor({
  id,
  latest,
  api,
  workspaceId,
  onClose,
  onSaved,
  onReconciled,
  notify,
}: {
  id?: string;
  latest: ReadonlyMap<string, PersonaReceipt>;
  api: CreativeWorkspaceApi;
  workspaceId: string;
  onClose: () => void;
  onSaved: () => void;
  onReconciled: (change: PersonaChange) => Persona | null;
  notify: (message: string) => void;
}) {
  const [persona, setPersona] = useState<Persona | null>(null);
  const [name, setName] = useState(""),
    [gender, setGender] = useState(""),
    [age, setAge] = useState(25),
    [details, setDetails] = useState("");
  const [dirty, setDirty] = useState(false),
    [loading, setLoading] = useState(!!id),
    [busy, setBusy] = useState(false),
    [readBlocked, setBlocked] = useState(false);
  const [error, setError] = useState("");
  const [pendingCreate, setPendingCreate] = useState<{
    key: string;
    body: string;
  } | null>(null);
  const [images, setImages] = useState<CreativeMediaRecord[]>([]),
    [mediaCursor, setMediaCursor] = useState<string | null>(null),
    [mediaRetryCursor, setMediaRetryCursor] = useState<string | null>(null),
    [mediaLoading, setMediaLoading] = useState(false),
    [mediaError, setMediaError] = useState("");
  const [selected, setSelected] = useState<ImageRef | null>(null),
    [previewReady, setPreviewReady] = useState(false),
    [previewError, setPreviewError] = useState(false),
    [previewAttempt, setPreviewAttempt] = useState(0);
  const [confirmReview, setConfirmReview] = useState(false),
    [confirmArchive, setConfirmArchive] = useState(false);
  const alive = useRef(true),
    command = useRef(false),
    reads = useRef(0),
    mediaReads = useRef(0),
    mediaBusy = useRef(false),
    mediaSeen = useRef(new Set<string>());
  const current = useCallback(
    () => alive.current && api.isCurrent?.() !== false,
    [api],
  );
  const apply = useCallback((row: Persona) => {
    setPersona(row);
    setName(row.name);
    setGender(row.attributes.gender ?? "");
    setAge(row.attributes.age ?? 25);
    setDetails(row.attributes.details ?? "");
    setDirty(false);
    setBlocked(false);
    setSelected(null);
    setPreviewReady(false);
    setConfirmReview(false);
    setConfirmArchive(false);
  }, []);
  const read = useCallback(
    async (personaId: string) => {
      const attempt = ++reads.current;
      setLoading(true);
      setError("");
      try {
        const result = await api.request<{ persona: Persona }>(
          `${base}/personas/${encodeURIComponent(personaId)}`,
        );
        if (!current() || attempt !== reads.current) return;
        if (result.persona.id !== personaId)
          throw Error("The saved persona did not match this selection.");
        const authoritative = onReconciled({ persona: result.persona });
        if (!authoritative) throw Error("This persona is no longer available.");
        apply(authoritative);
      } catch (cause) {
        if (current() && attempt === reads.current) {
          if (
            cause &&
            typeof cause === "object" &&
            "status" in cause &&
            cause.status === 404
          ) {
            onReconciled({ archivedId: personaId });
            setPersona(null);
            setName("");
            setDetails("");
            setSelected(null);
            setPreviewReady(false);
            setConfirmReview(false);
            setConfirmArchive(false);
          }
          setError(message(cause));
          setBlocked(true);
        }
      } finally {
        if (current() && attempt === reads.current) setLoading(false);
      }
    },
    [api, apply, current, onReconciled],
  );
  useEffect(() => {
    alive.current = true;
    if (id) void read(id);
    return () => {
      alive.current = false;
      reads.current++;
      mediaReads.current++;
    };
  }, [id, read]);
  const loadImages = useCallback(
    async (next: string | null = null) => {
      if (!current() || mediaBusy.current) return;
      mediaBusy.current = true;
      const attempt = ++mediaReads.current;
      setMediaLoading(true);
      setMediaError("");
      setMediaRetryCursor(next);
      if (!next) mediaSeen.current.clear();
      try {
        const query = new URLSearchParams({ limit: "100" });
        if (next) query.set("cursor", next);
        const result = await api.request<{
          media: CreativeMediaRecord[];
          nextCursor?: string | null;
        }>(`${base}/media?${query}`);
        if (!current() || attempt !== mediaReads.current) return;
        if (
          result.nextCursor &&
          (result.nextCursor === next ||
            mediaSeen.current.has(result.nextCursor))
        )
          throw Error(
            "The image list returned a repeated cursor. Refresh images.",
          );
        if (next) mediaSeen.current.add(next);
        setImages((previous) => [
          ...new Map(
            [...(next ? previous : []), ...result.media.filter(readyImage)].map(
              (row) => [row.id, row],
            ),
          ).values(),
        ]);
        setMediaCursor(result.nextCursor ?? null);
      } catch (cause) {
        if (current() && attempt === mediaReads.current)
          setMediaError(message(cause));
      } finally {
        if (attempt === mediaReads.current) mediaBusy.current = false;
        if (current() && attempt === mediaReads.current) setMediaLoading(false);
      }
    },
    [api, current],
  );
  useEffect(() => {
    if (persona?.id) void loadImages();
  }, [persona?.id, loadImages]);
  const select = (ref: ImageRef) => {
    if (selected?.id === ref.id && selected.version === ref.version) return;
    setSelected(ref);
    setPreviewReady(false);
    setPreviewError(false);
    setConfirmReview(false);
    setConfirmArchive(false);
  };
  const change = () => {
    setDirty(true);
    setConfirmReview(false);
    setConfirmArchive(false);
  };
  const admitted =
    !!persona &&
    ["quoted", "training", "ready"].includes(persona.trainingStatus);
  const observed = persona ? latest.get(persona.id) : undefined;
  const superseded =
    persona && observed?.persona && observed.persona.version > persona.version;
  const blocked = readBlocked || !!superseded;
  const locked = busy || loading || blocked || !!pendingCreate || admitted;
  async function save() {
    if (
      !current() ||
      command.current ||
      blocked ||
      loading ||
      admitted ||
      !name.trim() ||
      !Number.isInteger(age) ||
      age < 18 ||
      age > 60
    )
      return;
    const attributes: PersonaAttributes = {
      ...persona?.attributes,
      age,
      details,
    };
    if (gender) attributes.gender = gender as PersonaAttributes["gender"];
    else delete attributes.gender;
    const intent = pendingCreate ?? {
      key: crypto.randomUUID(),
      body: JSON.stringify({ name: name.trim(), attributes }),
    };
    command.current = true;
    setBusy(true);
    setError("");
    if (!persona) setPendingCreate(intent);
    try {
      const result = await api.request<{ persona: Persona }>(
        persona
          ? `${base}/personas/${encodeURIComponent(persona.id)}`
          : `${base}/personas`,
        {
          method: persona ? "PATCH" : "POST",
          body: persona
            ? JSON.stringify({
                expectedVersion: persona.version,
                name: name.trim(),
                attributes,
              })
            : intent.body,
          ...(!persona ? { headers: { "Idempotency-Key": intent.key } } : {}),
        },
      );
      if (!current()) return;
      setPendingCreate(null);
      apply(onReconciled({ persona: result.persona }) ?? result.persona);
      onSaved();
      notify("Persona profile saved. Review a base image separately.");
    } catch (cause) {
      if (!current()) return;
      setError(message(cause));
      const status =
        cause && typeof cause === "object" && "status" in cause
          ? Number(cause.status)
          : 0;
      if (persona || (status >= 400 && status < 500)) {
        setPendingCreate(null);
        setBlocked(true);
      }
    } finally {
      command.current = false;
      if (current()) setBusy(false);
    }
  }
  async function upload(files: File[]) {
    if (!current() || command.current || locked || dirty || !persona) return;
    const file = files[0];
    if (!file) return;
    command.current = true;
    setBusy(true);
    setError("");
    try {
      const row = await uploadCreativeMedia(api, file, "persona_base");
      if (!current()) return;
      if (!readyImage(row))
        throw Error("Choose a verified ready image for the base.");
      setImages((previous) => [
        row,
        ...previous.filter((item) => item.id !== row.id),
      ]);
      select({ id: row.id, version: row.version });
    } catch (cause) {
      if (current()) setError(message(cause));
    } finally {
      command.current = false;
      if (current()) setBusy(false);
    }
  }
  async function reviewOrArchive(archive: boolean) {
    if (
      !current() ||
      command.current ||
      locked ||
      dirty ||
      !persona ||
      (!archive && (!selected || !previewReady || !confirmReview))
    )
      return;
    command.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await api.request<{ persona: Persona }>(
        `${base}/personas/${encodeURIComponent(persona.id)}${archive ? "" : "/base-review"}`,
        {
          method: archive ? "DELETE" : "POST",
          body: JSON.stringify(
            archive
              ? { expectedVersion: persona.version }
              : {
                  expectedVersion: persona.version,
                  mediaId: selected?.id,
                  mediaVersion: selected?.version,
                },
          ),
        },
      );
      if (!current()) return;
      if (archive) {
        onReconciled({ archivedId: persona.id });
        onSaved();
        onClose();
        notify("Persona archived.");
      } else {
        apply(onReconciled({ persona: result.persona }) ?? result.persona);
        onSaved();
        notify("Exact base image reviewed. Training remains unavailable.");
      }
    } catch (cause) {
      if (current()) {
        setError(message(cause));
        setBlocked(true);
        setConfirmReview(false);
        setConfirmArchive(false);
      }
    } finally {
      command.current = false;
      if (current()) setBusy(false);
    }
  }
  const preview = selected
    ? `/api/workspaces/${encodeURIComponent(workspaceId)}/creative/media/${encodeURIComponent(selected.id)}/preview?version=${selected.version}`
    : null;
  const previewKey = `${preview}:${previewAttempt}`;
  const previewOwner = useRef(previewKey);
  previewOwner.current = previewKey;
  return (
    <Modal
      title="Persona draft"
      drawer
      onClose={() => {
        if (!command.current && !pendingCreate) onClose();
      }}
    >
      {loading && <p role="status">Loading saved persona…</p>}
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Saving or verifying persona…</p>}
      {blocked && (
        <p>
          Reload the saved persona before another change. Reload discards local
          edits.
        </p>
      )}
      {(persona || id) && (
        <Button
          disabled={busy || loading || !!pendingCreate}
          onClick={() => void read(persona?.id ?? id ?? "")}
        >
          Reload saved persona
        </Button>
      )}
      {(!id || persona) && (
        <>
          <label>
            Persona name
            <input
              maxLength={200}
              value={name}
              disabled={locked}
              onChange={(event) => {
                setName(event.target.value);
                change();
              }}
            />
          </label>
          <label>
            Gender
            <select
              value={gender}
              disabled={locked}
              onChange={(event) => {
                setGender(event.target.value);
                change();
              }}
            >
              <option value="">Unspecified</option>
              <option>Woman</option>
              <option>Man</option>
              <option>Non-binary</option>
            </select>
          </label>
          <label>
            Age
            <input
              type="number"
              min={18}
              max={60}
              value={age}
              disabled={locked}
              onChange={(event) => {
                setAge(Number(event.target.value));
                change();
              }}
            />
          </label>
          <label>
            Additional details
            <textarea
              maxLength={10000}
              value={details}
              disabled={locked}
              onChange={(event) => {
                setDetails(event.target.value);
                change();
              }}
            />
          </label>
          <Button
            disabled={
              busy ||
              loading ||
              blocked ||
              admitted ||
              !name.trim() ||
              !Number.isInteger(age) ||
              age < 18 ||
              age > 60 ||
              (!!persona && !dirty)
            }
            onClick={() => void save()}
          >
            {pendingCreate
              ? "Retry exact profile creation"
              : persona
                ? "Save profile changes"
                : "Save persona profile"}
          </Button>
        </>
      )}
      {pendingCreate && !busy && (
        <>
          <p>
            The creation outcome is uncertain. Retry the same profile request
            before changing it.
          </p>
          <Button
            onClick={() => {
              setPendingCreate(null);
              onSaved();
              onClose();
            }}
          >
            Close and refresh personas to reconcile
          </Button>
        </>
      )}
      {persona && (
        <>
          {admitted && (
            <p>
              This persona has training history. Profile/base changes and
              archive are unavailable here.
            </p>
          )}
          {superseded ? (
            <p>
              A newer profile is available. Review the latest version before
              continuing.
            </p>
          ) : (
            <p>
              Saved version {persona.version} ·{" "}
              {persona.baseReviewedAt
                ? "Base reviewed"
                : "Base review required"}
              . Training is unavailable.
            </p>
          )}
          {dirty && <p>Save profile changes before reviewing or archiving.</p>}
          {persona.baseMediaId && persona.baseMediaVersion && (
            <Button
              disabled={busy || loading || blocked || dirty}
              onClick={() =>
                select({
                  id: persona.baseMediaId as string,
                  version: persona.baseMediaVersion as number,
                })
              }
            >
              Use saved base image version {persona.baseMediaVersion}
            </Button>
          )}
          <h3>Choose a verified base image</h3>
          <Button
            disabled={busy || mediaLoading}
            onClick={() => {
              setSelected(null);
              setPreviewReady(false);
              setPreviewError(false);
              setConfirmReview(false);
              setImages([]);
              void loadImages();
            }}
          >
            Refresh images
          </Button>
          <fieldset
            disabled={locked || dirty}
            style={{ border: 0, padding: 0 }}
          >
            <UploadArea
              label="Upload base image"
              accept="image/jpeg,image/png,image/webp"
              onFiles={upload}
            />
          </fieldset>
          {mediaLoading && <p role="status">Loading available images…</p>}
          {mediaError && (
            <div role="alert">
              {mediaError}
              <Button
                disabled={busy || mediaLoading}
                onClick={() => void loadImages(mediaRetryCursor)}
              >
                Retry images
              </Button>
            </div>
          )}
          <div className="list-surface">
            {images.map((row) => (
              <label className="info-row" key={row.id}>
                <input
                  type="radio"
                  name="persona-base"
                  checked={
                    selected?.id === row.id && selected.version === row.version
                  }
                  disabled={locked || dirty}
                  onChange={() => select({ id: row.id, version: row.version })}
                />
                Image {row.id} · version {row.version}
              </label>
            ))}
          </div>
          {!mediaLoading && !mediaError && !images.length && (
            <p>No verified images in this workspace.</p>
          )}
          {mediaCursor && (
            <Button
              disabled={busy || mediaLoading || !!mediaError}
              onClick={() => void loadImages(mediaCursor)}
            >
              Load more images
            </Button>
          )}
          {selected && preview && (
            <section aria-label="Selected persona base">
              <p>
                Selected image {selected.id} · version {selected.version}
              </p>
              <Image
                key={previewKey}
                src={preview}
                width={480}
                height={480}
                alt="Selected persona base"
                unoptimized
                onLoad={() => {
                  if (current() && previewOwner.current === previewKey) {
                    setPreviewReady(true);
                    setPreviewError(false);
                  }
                }}
                onError={() => {
                  if (current() && previewOwner.current === previewKey) {
                    setPreviewReady(false);
                    setPreviewError(true);
                  }
                }}
              />
              {previewError && (
                <>
                  <p role="alert">
                    Private image preview unavailable. Base review is disabled.
                  </p>
                  <Button
                    onClick={() => {
                      setPreviewReady(false);
                      setPreviewError(false);
                      setPreviewAttempt((value) => value + 1);
                    }}
                  >
                    Retry image preview
                  </Button>
                </>
              )}
              <Button
                disabled={locked || dirty || !previewReady}
                onClick={() => setConfirmReview(true)}
              >
                Review selected base image
              </Button>
            </section>
          )}
          {confirmReview && selected && (
            <section aria-label="Confirm base review">
              <p>
                Confirm image {selected.id} version {selected.version} for
                persona version {persona.version}? This does not generate or
                train a model.
              </p>
              <Button
                disabled={locked || dirty || !previewReady}
                onClick={() => void reviewOrArchive(false)}
              >
                Confirm base image
              </Button>
            </section>
          )}
          {!confirmArchive ? (
            <Button
              disabled={locked || dirty}
              onClick={() => setConfirmArchive(true)}
            >
              Archive persona
            </Button>
          ) : (
            <section aria-label="Confirm persona archive">
              <p>
                Archive {persona.name}? It will no longer appear in active
                persona choices.
              </p>
              <Button
                disabled={locked || dirty}
                onClick={() => void reviewOrArchive(true)}
              >
                Confirm archive persona
              </Button>
              <Button disabled={busy} onClick={() => setConfirmArchive(false)}>
                Keep persona
              </Button>
            </section>
          )}
        </>
      )}
      <Button disabled={busy || !!pendingCreate} onClick={onClose}>
        Close persona
      </Button>
    </Modal>
  );
}
