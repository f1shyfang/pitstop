"use client";
import { useAuth } from "@clerk/nextjs";
import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type CreativeMediaRecord,
  uploadCreativeMedia,
  useWorkspace,
  useWorkspaceApi,
  workspaceScopeKey,
} from "@/modules/creative/client/workspace-client";
import { CustomAttachment } from "@/modules/creative/presentation/custom-attachment";
import { CustomSourcePreview } from "@/modules/creative/presentation/custom-source-preview";
import {
  SavedVariantInputs,
  SavedVariantSession,
} from "@/modules/creative/presentation/saved-variant-inputs";
import { StudioBuilder } from "@/modules/creative/presentation/studio-builder";
import { SchedulePlacement } from "@/modules/publishing/client/schedule-placement";
import { UploadArea } from "./app";
import { type Format, formats, studioTabs } from "./data";
import { MediaSetEditor, type StudioMediaSet } from "./media-set-editor";
import {
  Button,
  Empty,
  Icon,
  Modal,
  PageHeader,
  Pills,
  ReferenceImage,
  Tabs,
} from "./ui";

type StudioCreative = {
  id: string;
  title: string;
  formatKey: string;
  modeKey: string;
  version: number;
  createdAt: string;
  updatedAt?: string;
  archivedAt?: string | null;
  latestJob?: {
    id: string;
    executionState: string;
    settlementState: string;
    hasVerifiedOutput: boolean;
  } | null;
};

type CreativeListFilters = { kind: string; search: string };

type StudioVariant = {
  id: string;
  customAttachmentId?: string;
  creativeId: string;
  parentVariantId: string | null;
  lifecycle: string;
  draftInput: Record<string, unknown>;
  input?: Record<string, unknown>;
  submittedInput: Record<string, unknown> | null;
  inputHash: string | null;
  version: number;
  createdAt: string;
  script: {
    id: string;
    revision: number;
    language: string;
    body: Record<string, unknown>;
  } | null;
  annotation: {
    revisionId: string;
    revision: number;
    caption: string;
    feedback: "good" | "not_for_us" | null;
    headVersion: number;
  } | null;
  job: { id: string; executionState: string; settlementState: string } | null;
};

type StudioGeneratedJob = {
  id: string;
  operation: string;
  executionState: string;
  settlementState: string;
  outputs: {
    url: string;
    mime: string;
    byteSize: number;
    checksumSha256: string;
    width?: number | null;
    height?: number | null;
    durationMs?: number | null;
    expiresInSeconds: number;
  }[];
};

type CreativeCapability = {
  formatKey: string;
  modeKey: string;
  available: boolean;
  reason?: string;
  models?: { id: string; label: string; operation: "image" | "video" }[];
  options?: string[];
};

function scriptTextFromBody(body: unknown): string {
  if (typeof body === "string") return body;
  if (!body || typeof body !== "object" || Array.isArray(body)) return "";
  const text = (body as Record<string, unknown>).text;
  return typeof text === "string" ? text : "";
}

export function synchronizeStudioScriptDraft(
  current: {
    variantId: string | null;
    dirty: boolean;
    expectedCreativeVersion: number | null;
  },
  selectedVariant:
    | { id: string; script?: { body: unknown } | null }
    | undefined,
): {
  draft: {
    variantId: string | null;
    dirty: boolean;
    expectedCreativeVersion: number | null;
  };
  scriptText?: string;
  variantChanged: boolean;
} {
  const variantId = selectedVariant?.id ?? null;
  const variantChanged = current.variantId !== variantId;
  if (variantChanged) {
    return {
      draft: { variantId, dirty: false, expectedCreativeVersion: null },
      scriptText: scriptTextFromBody(selectedVariant?.script?.body),
      variantChanged: true,
    };
  }
  if (current.dirty) return { draft: current, variantChanged: false };
  return {
    draft: current,
    scriptText: scriptTextFromBody(selectedVariant?.script?.body),
    variantChanged: false,
  };
}

export function Studio({
  path,
  notify,
}: {
  path: string;
  notify: (s: string) => void;
}) {
  const api = useWorkspaceApi();
  const workspace = useWorkspace();
  const scopeKey = workspaceScopeKey(workspace);
  return (
    <StudioWorkspace
      key={scopeKey}
      path={path}
      notify={notify}
      api={api}
      workspace={workspace}
    />
  );
}

function StudioWorkspace({
  path,
  notify,
  api,
  workspace,
}: {
  path: string;
  notify: (s: string) => void;
  api: ReturnType<typeof useWorkspaceApi>;
  workspace: ReturnType<typeof useWorkspace>;
}) {
  const libraryAuth = useAuth();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new authenticated session must retire retained private drafts and commands.
  const resumeSession = useMemo(
    () => new SavedVariantSession(),
    [libraryAuth.sessionId],
  );
  const [creatives, setCreatives] = useState<StudioCreative[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [selected, setSelected] = useState<StudioCreative | null>(null);
  const [listFilters, setListFilters] = useState<CreativeListFilters>({
    kind: "",
    search: "",
  });
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const listRequest = useRef(0);
  const handleListQueryChange = useCallback((filters: CreativeListFilters) => {
    setListFilters((current) =>
      current.kind === filters.kind && current.search === filters.search
        ? current
        : filters,
    );
  }, []);
  const loadCreatives = useCallback(
    async (
      options: {
        cursor?: string | null;
        append?: boolean;
        filters?: CreativeListFilters;
      } = {},
    ) => {
      const requestId = ++listRequest.current;
      const filters = options.filters ?? listFilters;
      setListLoading(true);
      try {
        const query = new URLSearchParams({ limit: "24" });
        if (options.cursor) query.set("cursor", options.cursor);
        if (filters.kind) query.set("kind", filters.kind);
        if (filters.search.trim()) query.set("search", filters.search.trim());
        const result = await api.request<{
          creatives: StudioCreative[];
          nextCursor?: string | null;
        }>(
          `/api/workspaces/:workspaceId/creative/creatives?${query.toString()}`,
        );
        if (requestId !== listRequest.current || api.isCurrent?.() === false)
          return;
        const page = Array.isArray(result.creatives) ? result.creatives : [];
        setCreatives((current) =>
          options.append ? [...current, ...page] : page,
        );
        setNextCursor(result.nextCursor ?? null);
        setListError("");
      } catch (error) {
        if (requestId !== listRequest.current || api.isCurrent?.() === false)
          return;
        if (!options.append) setCreatives([]);
        setListError(apiMessage(error));
      } finally {
        if (requestId === listRequest.current && api.isCurrent?.() !== false) {
          setListLoading(false);
        }
      }
    },
    [api, listFilters],
  );
  useEffect(() => {
    void loadCreatives();
  }, [loadCreatives]);
  if (path.startsWith("/studio/create/"))
    return (
      <Builder
        key={path}
        slug={path.split("/").pop() || "slideshow"}
        notify={notify}
        onSaved={() => void loadCreatives()}
      />
    );
  if (path === "/studio/influencers") return <Influencers notify={notify} />;
  return (
    <>
      <PageHeader title="Studio">
        {path === "/studio" && (
          <span className="muted">
            {workspace.status === "ready" && workspace.name
              ? workspace.name
              : "Workspace data is resolved by your signed-in session."}
          </span>
        )}
      </PageHeader>
      <Tabs items={studioTabs} current={path} />
      {path === "/studio/library" ? (
        <Library
          key={JSON.stringify([
            libraryAuth.sessionId,
            libraryAuth.isLoaded,
            libraryAuth.isSignedIn,
          ])}
          creatives={creatives}
          loading={listLoading}
          error={listError}
          onSelect={setSelected}
          onRefresh={loadCreatives}
          nextCursor={nextCursor}
          onQueryChange={handleListQueryChange}
          onLoadMore={() => {
            if (nextCursor)
              void loadCreatives({ cursor: nextCursor, append: true });
          }}
        />
      ) : path === "/studio/create" ? (
        <Catalog />
      ) : (
        <>
          <section className="studio-hero">
            <h2>Start a workspace creative</h2>
            <p>
              Create a saved draft with your own script, prompt and verified
              workspace media. A configured provider and server quote are
              required before generation is available.
            </p>
            <div className="studio-composer">
              <Link className="button dark" href="/studio/create">
                Browse configured formats
              </Link>
            </div>
          </section>
          <nav className="shelf-links">
            {[
              ["Competitor ads", "remix", "studio-competitor-ads", ""],
              ["Formats", "grid", "studio-formats", ""],
              ["Trending", "trend", "studio-trending", ""],
              ["Your latest", "clock", "studio-latest", ""],
            ].map(([text, icon, id, count]) => (
              <a href={`#${id}`} className="button pill" key={id}>
                <Icon name={icon} size={17} />
                {text} <span className="muted">{count}</span>
              </a>
            ))}
          </nav>
          <section className="studio-section" id="studio-competitor-ads">
            <h2>Remix a competitor ad</h2>
            <p>Ads your competitors are running</p>
            <div className="surface quiet-empty">
              Competitor ads appear here when the Intelligence source is
              connected. No competitor evidence is available in this workspace
              yet.
            </div>
          </section>
          <section className="studio-section" id="studio-formats">
            <h2>Content formats</h2>
            <p>Every format you can make. Pick one to start it.</p>
            <Catalog overview />
          </section>
          <Trending />
          <section className="studio-section" id="studio-latest">
            <div className="split-heading">
              <div>
                <h2>Your latest</h2>
                <p>From chats, campaigns and Studio, newest first</p>
              </div>
              <Button href="/studio/library">Library ›</Button>
            </div>
            {listError ? (
              <Empty
                title="Workspace drafts are unavailable"
                description={listError}
              >
                <Button onClick={() => void loadCreatives()}>Try again</Button>
              </Empty>
            ) : listLoading ? (
              <div className="surface" role="status">
                Loading workspace drafts…
              </div>
            ) : creatives.length ? (
              <PostGrid
                creatives={creatives.slice(0, 6)}
                onSelect={setSelected}
              />
            ) : (
              <Empty
                title="No saved drafts yet"
                description="Drafts you save in Studio will appear here. No sample posts are loaded into this workspace."
              />
            )}
          </section>
        </>
      )}
      {selected && (
        <PostDetail
          key={selected.id}
          post={selected}
          resumeSession={resumeSession}
          onClose={() => setSelected(null)}
          api={api}
          onSaved={() => void loadCreatives()}
          notify={notify}
        />
      )}
    </>
  );
}
function Catalog({ overview = false }: { overview?: boolean }) {
  const api = useWorkspaceApi();
  const [filter, setFilter] = useState("All formats");
  const [search, setSearch] = useState("");
  const [capabilities, setCapabilities] = useState<CreativeCapability[]>([]);
  const [capabilityError, setCapabilityError] = useState("");
  const [capabilityLoading, setCapabilityLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    api
      .request<{ capabilities: CreativeCapability[] }>(
        "/api/workspaces/:workspaceId/creative/capabilities",
      )
      .then((result) => {
        if (!alive) return;
        setCapabilities(
          Array.isArray(result?.capabilities) ? result.capabilities : [],
        );
        setCapabilityError("");
      })
      .catch((error) => {
        if (!alive) return;
        setCapabilities([]);
        setCapabilityError(apiMessage(error));
      })
      .finally(() => {
        if (alive) setCapabilityLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [api]);
  const list = formats.filter(
    (f) =>
      (filter !== "Needs something" || f.needs) &&
      `${f.name} ${f.description}`.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <>
      {!overview && (
        <div className="filter-bar">
          <Pills
            items={["All formats", "Needs something"]}
            value={filter}
            onChange={setFilter}
          />
          <input
            type="search"
            className="format-search"
            aria-label="Search formats"
            placeholder="Search formats"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      )}
      {capabilityError ? (
        <div className="inline-notice" role="status">
          Format availability and provider pricing are unavailable.{" "}
          {capabilityError}
        </div>
      ) : capabilityLoading ? (
        <p className="muted small" role="status">
          Checking configured format availability…
        </p>
      ) : (
        <p className="muted small">
          Availability reflects formats configured for this workspace. A server
          quote is required before any generation.
        </p>
      )}
      {(overview ? ["All"] : [...new Set(formats.map((f) => f.group))]).map(
        (group) => {
          const items = list.filter(
            (f) => group === "All" || f.group === group,
          );
          return items.length ? (
            <section key={group} className="format-group">
              {!overview && (
                <h2 className="label">
                  {group} <span>{items.length}</span>
                </h2>
              )}
              <div className="format-grid">
                {items.map((f) => (
                  <FormatCard
                    format={f}
                    key={f.slug}
                    capability={findCapability(capabilities, f)}
                    capabilityLoading={capabilityLoading}
                    unavailable={Boolean(capabilityError)}
                  />
                ))}
              </div>
            </section>
          ) : null;
        },
      )}
      {!list.length && (
        <Empty
          title="No formats found"
          description="Try a different search or show all formats."
        />
      )}
    </>
  );
}
function FormatCard({
  format: f,
  capability,
  capabilityLoading,
  unavailable,
}: {
  format: Format;
  capability?: CreativeCapability;
  capabilityLoading: boolean;
  unavailable: boolean;
}) {
  return (
    <Link className="format-card" href={`/studio/create/${f.slug}`}>
      <ReferenceImage kind="formats" index={f.preview} />
      <div className="format-copy">
        <h3>{f.name}</h3>
        <p>{f.description}</p>
        <span className="credit-stamp">
          {capabilityLoading
            ? "Checking availability…"
            : unavailable
              ? "Availability unavailable"
              : capability?.available
                ? "Configured · quote required"
                : capability?.reason || "Unavailable for this workspace"}
        </span>
        {f.needs && <small>Needs {f.needs}</small>}
      </div>
    </Link>
  );
}
function Library({
  creatives,
  loading,
  error,
  onSelect,
  onRefresh,
  nextCursor,
  onQueryChange,
  onLoadMore,
}: {
  creatives: StudioCreative[];
  loading: boolean;
  error: string;
  onSelect: (creative: StudioCreative) => void;
  onRefresh: () => void;
  nextCursor: string | null;
  onQueryChange: (filters: CreativeListFilters) => void;
  onLoadMore: () => void;
}) {
  const api = useWorkspaceApi();
  const workspace = useWorkspace();
  const auth = useAuth();
  const [format, setFormat] = useState("All formats");
  const [search, setSearch] = useState("");
  const [media, setMedia] = useState<CreativeMediaRecord[]>([]);
  const [mediaError, setMediaError] = useState("");
  const [mediaLoading, setMediaLoading] = useState(true);
  const [mediaMessage, setMediaMessage] = useState("");
  const [uploading, setUploading] = useState(false);
  const uploadRunning = useRef(false);
  const [sets, setSets] = useState<StudioMediaSet[]>([]);
  const [setError, setSetError] = useState("");
  const [setModal, setSetModal] = useState(false);
  const [setSaving, setSetSaving] = useState(false);
  const [newSetMembers, setNewSetMembers] = useState<StudioMediaSet["members"]>(
    [],
  );
  const [newSetName, setNewSetName] = useState("");
  const [createIntent, setCreateIntent] = useState<{
    key: string;
    body: string;
  } | null>(null);
  const createIntentRef = useRef<{ key: string; body: string } | null>(null);
  const [createRejected, setCreateRejected] = useState(false);
  const [showCreationSets, setShowCreationSets] = useState(false);
  const [newSetError, setNewSetError] = useState("");
  const createPending = useRef(false);
  const [preview, setPreview] = useState<Record<string, string>>({});
  const [previewError, setPreviewError] = useState("");
  const [setType, setSetType] = useState<"image" | "video">("image");
  const [mediaCursor, setMediaCursor] = useState<string | null>(null);
  const [setsCursor, setSetsCursor] = useState<string | null>(null);
  const [setsLoading, setSetsLoading] = useState(true);
  const [editingSetId, setEditingSetId] = useState<string | null>(null);
  const alive = useRef(true);
  const mediaRequest = useRef(0);
  const setsRequest = useRef(0);
  const mediaPending = useRef(false);
  const mediaCursorsSeen = useRef(new Set<string>());
  const setsCursorsSeen = useRef(new Set<string>());
  const setsPending = useRef(false);
  const current = useCallback(
    () =>
      alive.current &&
      auth.isLoaded === true &&
      auth.isSignedIn === true &&
      workspace.status === "ready" &&
      api.isCurrent?.() !== false,
    [api, auth.isLoaded, auth.isSignedIn, workspace.status],
  );
  const loadMedia = useCallback(
    async (cursor: string | null = null) => {
      if (!current() || (cursor && mediaPending.current)) return;
      if (!cursor) {
        mediaCursorsSeen.current.clear();
        setMediaCursor(null);
      }
      const sequence = ++mediaRequest.current;
      mediaPending.current = true;
      setMediaLoading(true);
      try {
        const query = new URLSearchParams({ limit: "100" });
        if (cursor) query.set("cursor", cursor);
        const result = await api.request<{
          media: CreativeMediaRecord[];
          nextCursor?: string | null;
        }>(`/api/workspaces/:workspaceId/creative/media?${query}`);
        if (!current() || sequence !== mediaRequest.current) return;
        if (
          result.nextCursor &&
          (result.nextCursor === cursor ||
            mediaCursorsSeen.current.has(result.nextCursor))
        )
          throw Error("Media returned a repeated cursor. Refresh the library.");
        if (cursor) mediaCursorsSeen.current.add(cursor);
        setMedia((previous) => {
          const rows = Array.isArray(result.media) ? result.media : [];
          const seen = new Set(cursor ? previous.map((item) => item.id) : []);
          const unique = rows.filter((row) => {
            if (seen.has(row.id)) return false;
            seen.add(row.id);
            return true;
          });
          return cursor ? [...previous, ...unique] : unique;
        });
        setMediaCursor(result.nextCursor ?? null);
        setMediaError("");
      } catch (requestError) {
        if (!current() || sequence !== mediaRequest.current) return;
        if (!cursor) setMedia([]);
        setMediaError(apiMessage(requestError));
      } finally {
        if (sequence === mediaRequest.current) mediaPending.current = false;
        if (current() && sequence === mediaRequest.current)
          setMediaLoading(false);
      }
    },
    [api, current],
  );
  const loadSets = useCallback(
    async (cursor: string | null = null) => {
      if (!current() || (cursor && setsPending.current)) return;
      if (!cursor) {
        setsCursorsSeen.current.clear();
        setSetsCursor(null);
      }
      const sequence = ++setsRequest.current;
      setsPending.current = true;
      setSetsLoading(true);
      try {
        const query = new URLSearchParams({ limit: "100" });
        if (cursor) query.set("cursor", cursor);
        const result = await api.request<{
          sets: StudioMediaSet[];
          nextCursor?: string | null;
        }>(`/api/workspaces/:workspaceId/creative/sets?${query}`);
        if (!current() || sequence !== setsRequest.current) return;
        if (
          result.nextCursor &&
          (result.nextCursor === cursor ||
            setsCursorsSeen.current.has(result.nextCursor))
        )
          throw Error("Sets returned a repeated cursor. Refresh the library.");
        if (cursor) setsCursorsSeen.current.add(cursor);
        setSets((previous) => {
          const rows = Array.isArray(result.sets) ? result.sets : [];
          return cursor
            ? [
                ...previous,
                ...rows.filter(
                  (row) => !previous.some((item) => item.id === row.id),
                ),
              ]
            : rows;
        });
        setSetsCursor(result.nextCursor ?? null);
        setSetError("");
      } catch (requestError) {
        if (!current() || sequence !== setsRequest.current) return;
        if (!cursor) setSets([]);
        setSetError(apiMessage(requestError));
      } finally {
        if (sequence === setsRequest.current) setsPending.current = false;
        if (current() && sequence === setsRequest.current)
          setSetsLoading(false);
      }
    },
    [api, current],
  );
  useEffect(() => {
    alive.current = true;
    void loadMedia();
    void loadSets();
    return () => {
      alive.current = false;
      mediaRequest.current++;
      setsRequest.current++;
    };
  }, [loadMedia, loadSets]);
  useEffect(() => {
    const timeout = setTimeout(() => {
      onQueryChange({
        kind: format === "All formats" ? "" : format.toLowerCase(),
        search,
      });
    }, 250);
    return () => clearTimeout(timeout);
  }, [format, search, onQueryChange]);
  const readyMedia = media.filter((item) => item.status === "ready");
  const onUpload = async (files: File[]) => {
    if (
      !current() ||
      setModal ||
      editingSetId ||
      uploadRunning.current ||
      mediaPending.current
    )
      return;
    uploadRunning.current = true;
    setMediaMessage("");
    setUploading(true);
    try {
      for (const file of files) {
        if (!current()) return;
        try {
          await uploadCreativeMedia(api, file, "library");
        } catch (uploadError) {
          if (!current()) return;
          setMediaMessage(apiMessage(uploadError));
          break;
        }
      }
      if (current()) await loadMedia();
    } finally {
      uploadRunning.current = false;
      if (current()) setUploading(false);
    }
  };
  const loadPreview = async (item: CreativeMediaRecord) => {
    setPreviewError("");
    const workspaceId = workspace.id;
    if (!workspaceId || workspace.status !== "ready") {
      setPreviewError("Select a workspace before previewing media.");
      return;
    }
    setPreview((current) => ({
      ...current,
      [item.id]: `/api/workspaces/${encodeURIComponent(workspaceId)}/creative/media/${encodeURIComponent(item.id)}/preview?version=${encodeURIComponent(String(item.version))}`,
    }));
  };
  const sendCreateSet = async (intent: { key: string; body: string }) => {
    if (
      !current() ||
      createPending.current ||
      createIntentRef.current !== intent
    )
      return;
    createPending.current = true;
    setSetSaving(true);
    setNewSetError("");
    try {
      await api.request("/api/workspaces/:workspaceId/creative/sets", {
        method: "POST",
        headers: { "Idempotency-Key": intent.key },
        body: intent.body,
      });
      if (!current() || createIntentRef.current !== intent) return;
      createIntentRef.current = null;
      setCreateIntent(null);
      setCreateRejected(false);
      setSetModal(false);
      setNewSetName("");
      setNewSetMembers([]);
      setShowCreationSets(false);
      await loadSets();
    } catch (requestError) {
      if (!current() || createIntentRef.current !== intent) return;
      const status =
        requestError &&
        typeof requestError === "object" &&
        "status" in requestError
          ? Number(requestError.status)
          : 0;
      setCreateRejected(status >= 400 && status < 500);
      setNewSetError(apiMessage(requestError));
    } finally {
      createPending.current = false;
      if (current()) setSetSaving(false);
    }
  };
  const createSet = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      !current() ||
      createPending.current ||
      createIntentRef.current ||
      mediaLoading
    )
      return;
    if (
      newSetMembers.length > 100 ||
      new Set(newSetMembers.map((item) => item.mediaId)).size !==
        newSetMembers.length ||
      !newSetMembers.every((member) =>
        readyMedia.some(
          (item) =>
            item.id === member.mediaId &&
            item.version === member.mediaVersion &&
            item.mediaType === setType,
        ),
      )
    ) {
      setNewSetError(
        "Select up to 100 unique ready files of the selected media type. Remove unavailable selections before saving.",
      );
      return;
    }
    const intent = {
      key: crypto.randomUUID(),
      body: JSON.stringify({
        name: newSetName,
        mediaType: setType,
        members: newSetMembers.map((item, position) => ({ ...item, position })),
      }),
    };
    createIntentRef.current = intent;
    setCreateIntent(intent);
    setCreateRejected(false);
    await sendCreateSet(intent);
  };
  const resetCreation = () => {
    if (!current() || createPending.current || !createRejected) return;
    createIntentRef.current = null;
    setCreateIntent(null);
    setCreateRejected(false);
    setNewSetMembers([]);
    setNewSetError("");
    setShowCreationSets(false);
    void loadMedia();
    void loadSets();
  };
  return (
    <>
      <div className="filter-bar">
        <Pills
          items={["All formats", "Video", "Slideshow", "Image"]}
          value={format}
          onChange={setFormat}
        />
      </div>
      <input
        className="library-search"
        type="search"
        aria-label="Search the Library"
        placeholder="Search saved drafts"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {error ? (
        <Empty title="Workspace drafts are unavailable" description={error}>
          <Button onClick={onRefresh}>Try again</Button>
        </Empty>
      ) : loading ? (
        <div className="surface" role="status">
          Loading workspace drafts…
        </div>
      ) : creatives.length ? (
        <PostGrid creatives={creatives} onSelect={onSelect} />
      ) : (
        <Empty
          title="No saved drafts"
          description="Saved Creative drafts will appear here. No demo posts are copied into this workspace."
        />
      )}
      {nextCursor && (
        <Button onClick={onLoadMore} disabled={loading}>
          {loading ? "Loading…" : "Show more"}
        </Button>
      )}
      <section className="studio-section">
        <div className="split-heading">
          <div>
            <h2 className="label">Media</h2>
            <p>Only verified workspace files can be selected for a draft.</p>
          </div>
          <Button
            onClick={() => void loadMedia()}
            disabled={mediaLoading || uploading || setModal || !!editingSetId}
          >
            Refresh
          </Button>
        </div>
        <fieldset
          disabled={uploading || mediaLoading || setModal || !!editingSetId}
          style={{ border: 0, padding: 0, margin: 0 }}
        >
          <UploadArea
            label={uploading ? "Uploading and refreshing media…" : "Upload"}
            onFiles={onUpload}
          />
        </fieldset>
        {uploading && <p role="status">Uploading and refreshing media…</p>}
        {mediaMessage && (
          <div className="inline-notice" role="alert">
            {mediaMessage}
          </div>
        )}
        {mediaError && (
          <div role="alert">
            {mediaError}
            <Button
              disabled={mediaLoading}
              onClick={() => void loadMedia(mediaCursor)}
            >
              Retry media
            </Button>
          </div>
        )}
        {mediaLoading && media.length === 0 ? (
          <p className="muted" role="status">
            Loading verified media…
          </p>
        ) : readyMedia.length ? (
          <div className="post-grid">
            {readyMedia.map((item) => (
              <div className="post-card" key={item.id}>
                {preview[item.id] ? (
                  item.mediaType === "image" ? (
                    <Image
                      src={preview[item.id]}
                      alt={`Workspace media ${item.id}`}
                      width={600}
                      height={600}
                      unoptimized
                    />
                  ) : (
                    <WorkspaceVideo
                      src={preview[item.id]}
                      label={`Workspace video ${item.id}`}
                    />
                  )
                ) : (
                  <div className="reference-image extracted-media">
                    Verified {item.mediaType}
                  </div>
                )}
                <span className="post-title">Media {item.id}</span>
                <small>
                  {item.mimeType} · {item.bytes.toLocaleString()} bytes
                </small>
                <Button onClick={() => void loadPreview(item)}>Preview</Button>
              </div>
            ))}
          </div>
        ) : !mediaError ? (
          <Empty
            title="No verified media"
            description="Uploaded files appear after server-side verification."
          />
        ) : null}
        {mediaCursor && (
          <Button
            disabled={mediaLoading}
            onClick={() => void loadMedia(mediaCursor)}
          >
            Load more media
          </Button>
        )}
        {previewError && (
          <div className="inline-notice" role="alert">
            {previewError}
          </div>
        )}
      </section>
      <section className="studio-section">
        <div className="split-heading">
          <div>
            <h2 className="label">Sets</h2>
            <p>Ordered groups of verified media for supported formats.</p>
          </div>
          <Button disabled={setsLoading} onClick={() => void loadSets()}>
            Refresh sets
          </Button>
          <Button
            onClick={() => {
              if (!createIntentRef.current) {
                setNewSetMembers([]);
                setNewSetName("");
                setNewSetError("");
                setCreateRejected(false);
                setShowCreationSets(false);
              }
              setSetModal(true);
            }}
            disabled={
              setSaving ||
              uploading ||
              mediaLoading ||
              (!createIntent && !readyMedia.length)
            }
          >
            {createIntent ? "Resume set request" : "New set"}
          </Button>
        </div>
        {setError && (
          <div role="alert">
            {setError}
            <Button
              disabled={setsLoading}
              onClick={() => void loadSets(setsCursor)}
            >
              Retry sets
            </Button>
          </div>
        )}
        {setsLoading && sets.length === 0 ? (
          <p role="status">Loading media sets…</p>
        ) : sets.length ? (
          <div className="list-surface">
            {sets.map((set) => (
              <div className="info-row" key={set.id}>
                <div>
                  <strong>{set.name}</strong>
                  <p>
                    {set.mediaType} · {set.members.length} verified items ·
                    version {set.version}
                  </p>
                </div>
                <Button
                  disabled={uploading || mediaLoading}
                  onClick={() => setEditingSetId(set.id)}
                >
                  Edit set {set.name}
                </Button>
              </div>
            ))}
          </div>
        ) : !setError ? (
          <Empty
            title="No media sets"
            description="Create a set from verified files to select it in a supported builder."
          />
        ) : null}
      </section>
      {setsCursor && (
        <Button
          disabled={setsLoading}
          onClick={() => void loadSets(setsCursor)}
        >
          Load more sets
        </Button>
      )}
      {editingSetId && (
        <MediaSetEditor
          key={editingSetId}
          api={api}
          setId={editingSetId}
          media={media}
          mediaCursor={mediaCursor}
          mediaLoading={mediaLoading}
          mediaError={mediaError}
          loadMoreMedia={() => void loadMedia(mediaCursor)}
          onClose={() => setEditingSetId(null)}
          onSaved={() => void loadSets()}
        />
      )}
      <section className="studio-section">
        <h2 className="label">Inspiration</h2>
        <Empty
          title="Inspiration is unavailable"
          description="No authorized Intelligence sources are connected to this workspace."
        />
      </section>
      {setModal && (
        <Modal
          title="New media set"
          onClose={() => {
            if (!createPending.current) setSetModal(false);
          }}
        >
          <form onSubmit={(event) => void createSet(event)}>
            <label>
              Set name
              <input
                name="name"
                value={newSetName}
                onChange={(event) => {
                  if (!createIntentRef.current && !createPending.current)
                    setNewSetName(event.target.value);
                }}
                disabled={setSaving || !!createIntent}
                required
                maxLength={200}
                placeholder="Give your set a name"
              />
            </label>
            <label>
              Media type
              <select
                value={setType}
                disabled={setSaving || !!createIntent}
                onChange={(event) => {
                  setSetType(event.target.value as "image" | "video");
                  setNewSetMembers([]);
                  setNewSetError("");
                }}
              >
                <option value="image">Images</option>
                <option value="video">Videos</option>
              </select>
            </label>
            <div className="list-surface">
              {readyMedia
                .filter((item) => item.mediaType === setType)
                .map((item) => (
                  <label className="info-row" key={item.id}>
                    <input
                      type="checkbox"
                      name={`media-${item.id}`}
                      checked={newSetMembers.some(
                        (member) => member.mediaId === item.id,
                      )}
                      disabled={
                        setSaving ||
                        !!createIntent ||
                        (newSetMembers.length >= 100 &&
                          !newSetMembers.some(
                            (member) => member.mediaId === item.id,
                          ))
                      }
                      onChange={(event) => {
                        if (
                          !current() ||
                          createPending.current ||
                          createIntentRef.current
                        )
                          return;
                        const checked = event.target.checked;
                        setNewSetMembers((previous) =>
                          checked
                            ? previous.length >= 100 ||
                              previous.some(
                                (member) => member.mediaId === item.id,
                              )
                              ? previous
                              : [
                                  ...previous,
                                  {
                                    mediaId: item.id,
                                    mediaVersion: item.version,
                                    position: previous.length,
                                  },
                                ]
                            : previous.filter(
                                (member) => member.mediaId !== item.id,
                              ),
                        );
                      }}
                    />
                    <span>Media {item.id}</span>
                  </label>
                ))}
            </div>
            <ol aria-label="Selected new set members">
              {newSetMembers.map((member) => (
                <li key={member.mediaId}>
                  Media {member.mediaId} · version {member.mediaVersion}
                  <Button
                    disabled={setSaving || !!createIntent}
                    onClick={() =>
                      setNewSetMembers((previous) =>
                        previous.filter(
                          (item) => item.mediaId !== member.mediaId,
                        ),
                      )
                    }
                  >
                    Remove selected {member.mediaId}
                  </Button>
                </li>
              ))}
            </ol>
            <p role="status">
              {newSetMembers.length} of 100 media selected. Each set supports up
              to 100 files.
            </p>
            {newSetError && <p role="alert">{newSetError}</p>}
            {createIntent && !setSaving && (
              <div className="inline-notice">
                <p>
                  {createRejected
                    ? "The request was rejected. Reload choices before starting a new request."
                    : "The creation outcome is uncertain. Check saved sets or retry the exact request."}
                </p>
                {!createRejected && (
                  <Button onClick={() => void sendCreateSet(createIntent)}>
                    Retry exact creation
                  </Button>
                )}
                <Button
                  disabled={setsLoading}
                  onClick={() => {
                    setShowCreationSets(true);
                    void loadSets();
                  }}
                >
                  Check current sets
                </Button>
                {createRejected && (
                  <Button onClick={resetCreation}>
                    Reload choices and start again
                  </Button>
                )}
              </div>
            )}
            {showCreationSets && (
              <section aria-label="Current saved sets">
                <h3>Current saved sets</h3>
                {setsLoading && <p role="status">Loading saved sets…</p>}
                {setError && <p role="alert">{setError}</p>}
                {sets.map((set) => (
                  <p key={set.id}>
                    {set.name} · {set.id} · Version {set.version}
                  </p>
                ))}
                {!setsLoading && !setError && !sets.length && (
                  <p>No saved sets in this page.</p>
                )}
              </section>
            )}

            {mediaLoading && <p role="status">Loading available media…</p>}
            {mediaError && (
              <div role="alert">
                {mediaError}
                <Button
                  disabled={setSaving || !!createIntent || mediaLoading}
                  onClick={() => void loadMedia(mediaCursor)}
                >
                  Retry available media
                </Button>
              </div>
            )}
            {mediaCursor && !mediaError && (
              <Button
                disabled={setSaving || !!createIntent || mediaLoading}
                onClick={() => void loadMedia(mediaCursor)}
              >
                Load more available media
              </Button>
            )}
            <Button
              type="submit"
              className="dark"
              disabled={setSaving || !!createIntent || mediaLoading}
            >
              {setSaving ? "Saving…" : "Create set"}
            </Button>
          </form>
        </Modal>
      )}
    </>
  );
}
function PostGrid({
  creatives,
  onSelect,
}: {
  creatives: StudioCreative[];
  onSelect: (creative: StudioCreative) => void;
}) {
  return (
    <div className="post-grid">
      {creatives.map((creative) => (
        <button
          className="post-card"
          key={creative.id}
          type="button"
          onClick={() => onSelect(creative)}
        >
          <div className="reference-image extracted-media">
            {creative.latestJob?.hasVerifiedOutput
              ? "Verified output available"
              : creative.latestJob
                ? `${creative.latestJob.executionState} · ${creative.latestJob.settlementState}`
                : "No generation job yet"}
          </div>
          <span className="post-title">
            {formatForKey(creative.formatKey)} · {creative.title}
          </span>
          <small>
            Saved · updated{" "}
            {formatDate(creative.updatedAt ?? creative.createdAt)}
          </small>
        </button>
      ))}
    </div>
  );
}
function PostDetail({
  post,
  resumeSession,
  onClose,
  api,
  onSaved,
  notify,
}: {
  post: StudioCreative;
  resumeSession: SavedVariantSession;
  onClose: () => void;
  api: ReturnType<typeof useWorkspaceApi>;
  onSaved: () => void;
  notify: (s: string) => void;
}) {
  const auth = useAuth();
  const [creative, setCreative] = useState(post);
  const [variants, setVariants] = useState<StudioVariant[]>([]);
  const [selectedVariantId, setSelectedVariantId] = useState("");
  const [job, setJob] = useState<StudioGeneratedJob | null>(null);
  const [loading, setLoading] = useState(true);
  const [jobLoading, setJobLoading] = useState(false);
  const [script, setScript] = useState("");
  const [caption, setCaption] = useState("");
  const [feedback, setFeedback] = useState<"good" | "not_for_us" | "">("");
  const [editingScript, setEditingScript] = useState(false);
  const [savingScript, setSavingScript] = useState(false);
  const [savingAnnotation, setSavingAnnotation] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [attachedCustomVariantId, setAttachedCustomVariantId] = useState<
    string | null
  >(null);
  const [error, setError] = useState("");
  const [errorOwner, setErrorOwner] = useState("");
  const [errorVariantOwner, setErrorVariantOwner] = useState("");
  const selectedVariant = variants.find(
    (variant) => variant.id === selectedVariantId,
  );
  const detailOwner = JSON.stringify([
    post.id,
    auth.sessionId ?? "",
    Boolean(auth.isLoaded && auth.isSignedIn),
  ]);
  const annotationRevisionOwner = JSON.stringify([
    detailOwner,
    selectedVariant?.id ?? "",
    selectedVariant?.annotation?.revisionId ?? "",
    selectedVariant?.annotation?.headVersion ?? 0,
  ]);
  const currentDetailOwner = useRef(detailOwner);
  currentDetailOwner.current = detailOwner;
  const currentSelectedVariantId = useRef(selectedVariantId);
  currentSelectedVariantId.current = selectedVariantId;
  const detailSequence = useRef(0);
  const [loadedDetailOwner, setLoadedDetailOwner] = useState("");
  const detailSessionReady =
    auth.isLoaded &&
    auth.isSignedIn === true &&
    Boolean(auth.sessionId) &&
    api.isCurrent?.() !== false;
  const detailReady = loadedDetailOwner === detailOwner && detailSessionReady;
  const currentDetailSession = useRef({
    owner: detailOwner,
    ready: detailSessionReady,
  });
  currentDetailSession.current = {
    owner: detailOwner,
    ready: detailSessionReady,
  };
  const annotationSequence = useRef(0);
  const annotationController = useRef<AbortController | null>(null);
  const scriptSequence = useRef(0);
  const scriptController = useRef<AbortController | null>(null);
  const archiveSequence = useRef(0);
  const archiveController = useRef<AbortController | null>(null);
  const [annotationDraftOwner, setAnnotationDraftOwner] = useState("");
  const currentAnnotationDraftOwner = useRef(annotationDraftOwner);
  currentAnnotationDraftOwner.current = annotationDraftOwner;
  const currentAnnotationOwner = useRef({
    variantId: selectedVariantId,
    sessionId: auth.sessionId,
    headId: "",
    headVersion: 0,
  });
  currentAnnotationOwner.current = {
    variantId: selectedVariantId,
    sessionId: auth.sessionId,
    headId: selectedVariant?.annotation?.revisionId ?? "",
    headVersion: selectedVariant?.annotation?.headVersion ?? 0,
  };
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      annotationSequence.current++;
      scriptSequence.current++;
      archiveSequence.current++;
      detailSequence.current++;
      annotationController.current?.abort();
      scriptController.current?.abort();
      archiveController.current?.abort();
    };
  }, []);
  const [jobError, setJobError] = useState("");
  const scriptDraft = useRef<{
    variantId: string | null;
    dirty: boolean;
    expectedCreativeVersion: number | null;
  }>({ variantId: null, dirty: false, expectedCreativeVersion: null });
  const loadDetails = useCallback(
    async (signal?: AbortSignal) => {
      const owner = detailOwner;
      const requestId = ++detailSequence.current;
      const current = () =>
        mounted.current &&
        detailSequence.current === requestId &&
        currentDetailOwner.current === owner &&
        auth.isLoaded === true &&
        auth.isSignedIn === true &&
        Boolean(auth.sessionId) &&
        api.isCurrent?.() !== false;
      const readTicket = resumeSession.readStarted();
      setLoading(true);
      setLoadedDetailOwner("");
      setError("");
      setErrorOwner(owner);
      setErrorVariantOwner("");
      try {
        if (!current()) return;
        const [detail, variantResponse] = await Promise.all([
          api.request<{ creative: StudioCreative }>(
            `/api/workspaces/:workspaceId/creative/creatives/${encodeURIComponent(post.id)}`,
            { signal },
          ),
          api.request<{ variants: StudioVariant[] }>(
            `/api/workspaces/:workspaceId/creative/creatives/${encodeURIComponent(post.id)}/variants`,
            { signal },
          ),
        ]);
        if (!current()) return;
        const nextVariants = Array.isArray(variantResponse.variants)
          ? variantResponse.variants.map((variant) => ({
              ...variant,
              // The mounted Creative API returns input; retain older client DTOs.
              draftInput: variant.draftInput ?? variant.input ?? {},
            }))
          : [];
        resumeSession.readCompleted(post.id, readTicket, nextVariants);
        setCreative(detail.creative);
        setVariants(nextVariants);
        setSelectedVariantId((current) =>
          nextVariants.some((variant) => variant.id === current)
            ? current
            : (nextVariants[0]?.id ?? ""),
        );
        setLoadedDetailOwner(owner);
      } catch (loadError) {
        if (current()) {
          setError(apiMessage(loadError));
          setErrorOwner(owner);
          setErrorVariantOwner("");
        }
      } finally {
        if (current()) setLoading(false);
      }
    },
    [
      api,
      post.id,
      detailOwner,
      auth.isLoaded,
      auth.isSignedIn,
      auth.sessionId,
      resumeSession,
    ],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadDetails(controller.signal);
    return () => controller.abort();
  }, [loadDetails]);

  useEffect(() => {
    scriptSequence.current++;
    scriptController.current?.abort();
    scriptController.current = null;
    setSavingScript(false);
    annotationSequence.current++;
    annotationController.current?.abort();
    annotationController.current = null;
    setSavingAnnotation(false);
    setError("");
    setErrorOwner(detailOwner);
    setErrorVariantOwner("");
    const nextDraft = synchronizeStudioScriptDraft(
      scriptDraft.current,
      selectedVariant,
    );
    scriptDraft.current = nextDraft.draft;
    if (nextDraft.variantChanged) setEditingScript(false);
    if (nextDraft.scriptText !== undefined) setScript(nextDraft.scriptText);
    if (currentAnnotationDraftOwner.current !== annotationRevisionOwner) {
      setCaption(selectedVariant?.annotation?.caption ?? "");
      setFeedback(selectedVariant?.annotation?.feedback ?? "");
      setAnnotationDraftOwner(annotationRevisionOwner);
    }
    setJob(null);
    setJobError("");
  }, [selectedVariant, detailOwner, annotationRevisionOwner]);

  const readJob = useCallback(
    async (jobId: string) => {
      setJobLoading(true);
      setJobError("");
      try {
        const result = await api.request<{ job: StudioGeneratedJob }>(
          `/api/workspaces/:workspaceId/creative/jobs/${encodeURIComponent(jobId)}`,
        );
        if (api.isCurrent?.() !== false) setJob(result.job);
        return result.job;
      } catch (readError) {
        if (api.isCurrent?.() !== false) setJobError(apiMessage(readError));
        return null;
      } finally {
        if (api.isCurrent?.() !== false) setJobLoading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    const jobId = selectedVariant?.job?.id;
    if (!jobId) {
      setJob(null);
      return;
    }
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const next = await readJob(jobId);
      if (!current || !next || api.isCurrent?.() === false) return;
      const terminal =
        (next.executionState === "output_verified" &&
          next.settlementState === "captured") ||
        next.executionState === "failed_definitive" ||
        next.executionState === "cancelled_confirmed";
      if (!terminal) timer = setTimeout(() => void poll(), 2500);
    };
    void poll();
    return () => {
      current = false;
      if (timer) clearTimeout(timer);
    };
  }, [api, readJob, selectedVariant?.job?.id]);

  const saveRevision = async () => {
    const owner = detailOwner;
    const variantId = selectedVariant?.id ?? null;
    const operationId = ++scriptSequence.current;
    const controller = new AbortController();
    scriptController.current?.abort();
    scriptController.current = controller;
    const valid = () =>
      mounted.current &&
      scriptSequence.current === operationId &&
      currentDetailOwner.current === owner &&
      currentSelectedVariantId.current === variantId &&
      detailReady &&
      api.isCurrent?.() !== false;
    if (!valid()) return;
    setSavingScript(true);
    setError("");
    setErrorOwner(owner);
    setErrorVariantOwner("");
    try {
      await api.request(
        `/api/workspaces/:workspaceId/creative/creatives/${encodeURIComponent(creative.id)}/scripts`,
        {
          signal: controller.signal,
          method: "POST",
          body: JSON.stringify({
            expectedCreativeVersion:
              scriptDraft.current.expectedCreativeVersion ?? creative.version,
            body: script.trim(),
            language: selectedVariant?.script?.language ?? "en",
          }),
        },
      );
      if (!valid()) return;
      scriptDraft.current = {
        variantId: selectedVariant?.id ?? null,
        dirty: false,
        expectedCreativeVersion: null,
      };
      notify("Script revision saved to this workspace.");
      setEditingScript(false);
      await loadDetails();
      if (!valid()) return;
      onSaved();
    } catch (saveError) {
      if (valid()) {
        setError(apiMessage(saveError));
        setErrorOwner(owner);
        setErrorVariantOwner("");
      }
    } finally {
      if (scriptController.current === controller)
        scriptController.current = null;
      if (valid()) setSavingScript(false);
    }
  };

  const saveAnnotation = async () => {
    if (!selectedVariant?.annotation) return;
    const variantId = selectedVariant.id;
    const head = selectedVariant.annotation;
    const sessionId = auth.sessionId;
    const owner = detailOwner;
    const draftOwner = annotationRevisionOwner;
    const sequence = ++annotationSequence.current;
    const controller = new AbortController();
    annotationController.current?.abort();
    annotationController.current = controller;
    const valid = () =>
      mounted.current &&
      annotationSequence.current === sequence &&
      currentDetailSession.current.owner === owner &&
      currentDetailSession.current.ready &&
      currentAnnotationDraftOwner.current === draftOwner &&
      api.isCurrent?.() !== false &&
      currentAnnotationOwner.current.sessionId === sessionId &&
      currentAnnotationOwner.current.variantId === variantId &&
      currentAnnotationOwner.current.headId === head.revisionId &&
      currentAnnotationOwner.current.headVersion === head.headVersion;
    if (!valid()) {
      controller.abort();
      if (annotationController.current === controller)
        annotationController.current = null;
      return;
    }
    setSavingAnnotation(true);
    setError("");
    setErrorOwner(detailOwner);
    setErrorVariantOwner(annotationRevisionOwner);
    try {
      const result = await api.request<{
        annotation: NonNullable<StudioVariant["annotation"]> & {
          createdAt?: string;
        };
      }>(
        `/api/workspaces/:workspaceId/creative/variants/${encodeURIComponent(selectedVariant.id)}/annotations`,
        {
          signal: controller.signal,
          method: "PATCH",
          body: JSON.stringify({
            expectedVersion: selectedVariant.annotation.headVersion,
            caption: caption.trim(),
            feedback: feedback || null,
          }),
        },
      );
      if (!valid()) return;
      setVariants((current) =>
        current.map((variant) =>
          variant.id === selectedVariant.id
            ? { ...variant, annotation: result.annotation }
            : variant,
        ),
      );
      notify("Caption and feedback revision saved.");
    } catch (saveError) {
      if (valid()) {
        setError(apiMessage(saveError));
        setErrorOwner(detailOwner);
        setErrorVariantOwner(annotationRevisionOwner);
      }
    } finally {
      if (annotationController.current === controller)
        annotationController.current = null;
      if (valid()) setSavingAnnotation(false);
    }
  };

  const archive = async () => {
    const owner = detailOwner;
    const creativeId = creative.id;
    const expectedVersion = creative.version;
    const variantId = selectedVariantId;
    const operationId = ++archiveSequence.current;
    const controller = new AbortController();
    archiveController.current?.abort();
    archiveController.current = controller;
    const valid = () =>
      mounted.current &&
      archiveSequence.current === operationId &&
      currentDetailOwner.current === owner &&
      currentSelectedVariantId.current === variantId &&
      creative.id === creativeId &&
      detailReady &&
      api.isCurrent?.() !== false;
    if (!valid()) return;
    setArchiving(true);
    setError("");
    setErrorOwner(owner);
    setErrorVariantOwner("");
    try {
      await api.request(
        `/api/workspaces/:workspaceId/creative/creatives/${encodeURIComponent(creative.id)}`,
        {
          signal: controller.signal,
          method: "DELETE",
          body: JSON.stringify({ expectedVersion }),
        },
      );
      if (!valid()) return;
      notify("Creative archived.");
      onSaved();
      onClose();
    } catch (archiveError) {
      if (valid()) {
        setError(apiMessage(archiveError));
        setErrorOwner(owner);
        setErrorVariantOwner("");
        setConfirmArchive(false);
      }
    } finally {
      if (archiveController.current === controller)
        archiveController.current = null;
      if (valid()) setArchiving(false);
    }
  };

  const outputs = job?.outputs ?? [];
  return (
    <Modal
      title={`${formatForKey(creative.formatKey)} · ${creative.title}`}
      onClose={onClose}
      wide
    >
      <div className="post-detail">
        {!detailSessionReady ? (
          <div className="post-preview" role="status">
            Loading saved creative…
          </div>
        ) : error &&
          errorOwner === detailOwner &&
          (!errorVariantOwner ||
            errorVariantOwner === annotationRevisionOwner) ? (
          <div className="post-preview">
            <Empty title="Creative details are unavailable" description={error}>
              <Button onClick={() => void loadDetails()}>Try again</Button>
            </Empty>
          </div>
        ) : loading || loadedDetailOwner !== detailOwner ? (
          <div className="post-preview" role="status">
            Loading saved creative…
          </div>
        ) : (
          <div className="post-preview">
            {creative.formatKey === "custom" && selectedVariant ? (
              <CustomSourcePreview
                api={api}
                input={selectedVariant.draftInput}
                creativeId={creative.id}
                variantId={selectedVariant.id}
                expectedMode={creative.modeKey}
              />
            ) : outputs.length ? (
              outputs.map((output, index) => (
                <div
                  className="generated-output"
                  key={`${output.checksumSha256}-${output.mime}-${output.byteSize}`}
                >
                  {output.mime.startsWith("image/") ? (
                    <Image
                      src={output.url}
                      alt={`Generated output ${index + 1}`}
                      width={output.width ?? 720}
                      height={output.height ?? 720}
                      unoptimized
                    />
                  ) : output.mime.startsWith("video/") ? (
                    <WorkspaceVideo
                      src={output.url}
                      label={`Generated video ${index + 1}`}
                    />
                  ) : (
                    <p className="muted">Verified output · {output.mime}</p>
                  )}
                  <a
                    className="button"
                    href={output.url}
                    target="_blank"
                    rel="noreferrer"
                    download
                  >
                    Download output
                  </a>
                  <small className="muted">
                    Private access expires in about{" "}
                    {Math.max(1, Math.ceil(output.expiresInSeconds / 60))}{" "}
                    minutes.
                  </small>
                </div>
              ))
            ) : (
              <div className="reference-image extracted-media">
                {selectedVariant?.job
                  ? jobLoading
                    ? "Checking generation result…"
                    : `No verified output · ${job?.executionState ?? selectedVariant.job.executionState}`
                  : "No generation job recorded for this variant"}
              </div>
            )}
            {jobError && (
              <div className="inline-notice" role="alert">
                {jobError}
              </div>
            )}
            {selectedVariant?.job && (
              <Button
                onClick={() =>
                  selectedVariant?.job && void readJob(selectedVariant.job.id)
                }
                disabled={jobLoading}
              >
                Refresh result access
              </Button>
            )}
          </div>
        )}
        <div className="post-controls">
          {!detailReady ? (
            error &&
            errorOwner === detailOwner &&
            (!errorVariantOwner ||
              errorVariantOwner === annotationRevisionOwner) ? (
              <Empty
                title="Creative details are unavailable"
                description={error}
              >
                <Button onClick={() => void loadDetails()}>Try again</Button>
              </Empty>
            ) : (
              <div role="status">Loading saved state…</div>
            )
          ) : (
            <>
              <p className="muted">
                {loading
                  ? "Loading saved state…"
                  : `Version ${creative.version} · ${selectedVariant?.lifecycle ?? "No variant yet"}`}
              </p>
              {variants.length > 0 && (
                <label>
                  Saved variant
                  <select
                    value={selectedVariantId}
                    onChange={(event) =>
                      setSelectedVariantId(event.target.value)
                    }
                  >
                    {variants.map((variant, index) => (
                      <option key={variant.id} value={variant.id}>
                        Variant {variants.length - index} ·{" "}
                        {formatDate(variant.createdAt)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {creative.formatKey !== "custom" && selectedVariant && (
                <SavedVariantInputs
                  api={api}
                  creative={creative}
                  variant={selectedVariant}
                  session={resumeSession}
                  notify={notify}
                  onSaved={() => {
                    void loadDetails();
                    onSaved();
                  }}
                />
              )}
              {creative.formatKey === "custom" && selectedVariant && (
                <CustomAttachment
                  api={api}
                  creativeId={creative.id}
                  variantId={selectedVariant.id}
                  expectedCreativeVersion={creative.version}
                  expectedVariantVersion={selectedVariant.version}
                  input={selectedVariant.draftInput}
                  onSaved={() => {
                    void loadDetails();
                    onSaved();
                  }}
                  onAttachedChange={(attached) =>
                    setAttachedCustomVariantId(
                      attached ? selectedVariant.id : null,
                    )
                  }
                />
              )}
              <div className="inline wrap">
                {creative.formatKey === "custom" &&
                (Boolean(selectedVariant?.customAttachmentId) ||
                  attachedCustomVariantId ===
                    selectedVariant?.id) ? null : selectedVariant ? (
                  <SchedulePlacement
                    creativeVersionId={selectedVariant.id}
                    caption={selectedVariant.annotation?.caption ?? ""}
                  />
                ) : (
                  <Button
                    disabled
                    title="Save a creative variant before scheduling"
                  >
                    Schedule post
                  </Button>
                )}
                <Button
                  onClick={() => {
                    if (editingScript) {
                      scriptDraft.current = {
                        variantId: selectedVariant?.id ?? null,
                        dirty: false,
                        expectedCreativeVersion: null,
                      };
                      setScript(
                        scriptTextFromBody(selectedVariant?.script?.body),
                      );
                      setEditingScript(false);
                      return;
                    }
                    scriptDraft.current = {
                      variantId: selectedVariant?.id ?? null,
                      dirty: false,
                      expectedCreativeVersion: creative.version,
                    };
                    setScript(
                      scriptTextFromBody(selectedVariant?.script?.body),
                    );
                    setEditingScript(true);
                  }}
                  disabled={loading}
                >
                  New script revision
                </Button>
                <Button
                  onClick={() => setConfirmArchive(true)}
                  disabled={loading || archiving}
                >
                  Archive
                </Button>
              </div>
              {editingScript && (
                <div className="form-panel">
                  <label>
                    New script revision
                    <textarea
                      rows={5}
                      maxLength={10_000}
                      value={script}
                      onChange={(event) => {
                        scriptDraft.current.dirty = true;
                        setScript(event.target.value);
                      }}
                      placeholder="Write a new script. This creates a new draft revision and keeps the prior one."
                    />
                  </label>
                  <Button
                    className="dark"
                    disabled={savingScript || script.trim().length < 1}
                    onClick={() => void saveRevision()}
                  >
                    {savingScript ? "Saving…" : "Save new revision"}
                  </Button>
                </div>
              )}
              {detailReady &&
                annotationDraftOwner === annotationRevisionOwner &&
                selectedVariant?.annotation && (
                  <div className="form-panel">
                    <label>
                      Caption
                      <textarea
                        rows={4}
                        maxLength={5000}
                        value={caption}
                        disabled={savingAnnotation}
                        onChange={(event) => setCaption(event.target.value)}
                      />
                    </label>
                    <label>
                      Feedback
                      <select
                        value={feedback}
                        disabled={savingAnnotation}
                        onChange={(event) =>
                          setFeedback(
                            event.target.value as "good" | "not_for_us" | "",
                          )
                        }
                      >
                        <option value="">No feedback</option>
                        <option value="good">Good</option>
                        <option value="not_for_us">Not for us</option>
                      </select>
                    </label>
                    <Button
                      className="dark"
                      onClick={() => void saveAnnotation()}
                      disabled={savingAnnotation || caption.length > 5000}
                    >
                      {savingAnnotation
                        ? "Saving…"
                        : `Save caption and feedback · revision ${selectedVariant.annotation.revision}`}
                    </Button>
                  </div>
                )}
              {error &&
                errorOwner === detailOwner &&
                (!errorVariantOwner ||
                  errorVariantOwner === annotationRevisionOwner) &&
                annotationDraftOwner === annotationRevisionOwner && (
                  <div className="inline-notice" role="alert">
                    {error}
                  </div>
                )}
              {confirmArchive && (
                <div className="form-panel">
                  <p>
                    Archive “{creative.title}”? Retained or active media may
                    prevent this action.
                  </p>
                  <div className="inline wrap">
                    <Button
                      className="dark"
                      onClick={() => void archive()}
                      disabled={archiving}
                    >
                      {archiving ? "Archiving…" : "Confirm archive"}
                    </Button>
                    <Button
                      onClick={() => setConfirmArchive(false)}
                      disabled={archiving}
                    >
                      Keep creative
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
function Trending() {
  return (
    <section className="studio-section" id="studio-trending">
      <div className="split-heading">
        <div>
          <h2>Creative inspiration</h2>
          <p>Authorized sources from Intelligence will appear here.</p>
        </div>
      </div>
      <Empty
        title="No authorized inspiration sources"
        description="Trending counts and remix options will appear only after Intelligence supplies a current source with provenance and permission."
      />
    </section>
  );
}
function Builder({
  slug,
  notify,
  onSaved,
}: {
  slug: string;
  notify: (s: string) => void;
  onSaved: () => void;
}) {
  return <StudioBuilder slug={slug} notify={notify} onSaved={onSaved} />;
}
function Influencers({ notify }: { notify: (s: string) => void }) {
  const api = useWorkspaceApi();
  const [personas, setPersonas] = useState<StudioPersona[]>([]);
  const [trainingReason, setTrainingReason] = useState(
    "Training integration is unavailable.",
  );
  const [trainingAvailable, setTrainingAvailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [source, setSource] = useState("Upload your own");
  const [age, setAge] = useState(25);
  const [name, setName] = useState("");
  const [gender, setGender] = useState("");
  const [details, setDetails] = useState("");
  const [baseMedia, setBaseMedia] = useState<CreativeMediaRecord | null>(null);
  const [baseMediaList, setBaseMediaList] = useState<CreativeMediaRecord[]>([]);
  const [formError, setFormError] = useState("");

  const loadPersonas = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api.request<{
        personas: StudioPersona[];
        training?: { available: boolean; reason?: string };
      }>("/api/workspaces/:workspaceId/creative/personas?limit=100");
      setPersonas(Array.isArray(result.personas) ? result.personas : []);
      setTrainingAvailable(result.training?.available === true);
      setTrainingReason(
        result.training?.reason ||
          "Persona training is not configured for this workspace.",
      );
      setError("");
    } catch (requestError) {
      setPersonas([]);
      setError(apiMessage(requestError));
    } finally {
      setLoading(false);
    }
  }, [api]);

  const loadBaseMedia = useCallback(async () => {
    try {
      const result = await api.request<{ media: CreativeMediaRecord[] }>(
        "/api/workspaces/:workspaceId/creative/media?context=persona_base&limit=100",
      );
      setBaseMediaList(
        (result.media ?? []).filter(
          (item) => item.mediaType === "image" && item.status === "ready",
        ),
      );
    } catch {
      setBaseMediaList([]);
    }
  }, [api]);

  useEffect(() => {
    void loadPersonas();
    void loadBaseMedia();
  }, [loadPersonas, loadBaseMedia]);

  const onBaseUpload = async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setUploading(true);
    setFormError("");
    try {
      const media = await uploadCreativeMedia(api, file, "persona_base");
      if (media.mediaType !== "image")
        throw new Error("A persona base must be an image.");
      setBaseMedia(media);
      await loadBaseMedia();
    } catch (uploadError) {
      setFormError(apiMessage(uploadError));
    } finally {
      setUploading(false);
    }
  };

  const savePersona = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setFormError("");
    try {
      const result = await api.request<{ persona: StudioPersona }>(
        "/api/workspaces/:workspaceId/creative/personas",
        {
          method: "POST",
          body: JSON.stringify({
            name: name.trim(),
            attributes: {
              gender,
              age,
              source: source === "Upload your own" ? "upload" : "gallery",
              details: details.trim(),
            },
          }),
        },
      );
      if (baseMedia) {
        await api.request<{ persona: StudioPersona }>(
          `/api/workspaces/:workspaceId/creative/personas/${encodeURIComponent(result.persona.id)}/base-review`,
          {
            method: "POST",
            body: JSON.stringify({
              expectedVersion: result.persona.version,
              mediaId: baseMedia.id,
              mediaVersion: baseMedia.version,
            }),
          },
        );
      }
      setOpen(false);
      setName("");
      setGender("");
      setDetails("");
      setBaseMedia(null);
      await loadPersonas();
      notify(
        "Persona profile saved. Training remains unavailable until its data and provider integration are configured.",
      );
    } catch (saveError) {
      setFormError(apiMessage(saveError));
      await loadPersonas();
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="builder-top">
        <Button href="/studio">‹ Studio</Button>
        <span className="muted">Personas are workspace records.</span>
      </div>
      <PageHeader
        title="Influencers"
        description="Create reusable persona profiles and attach verified base images."
      >
        <Button
          className="dark"
          onClick={() => {
            setOpen(true);
            setFormError("");
          }}
        >
          {" "}
          <Icon name="plus" /> New influencer
        </Button>
      </PageHeader>
      <div className="inline-notice split-heading">
        <Icon name="info" />
        <p>
          {trainingAvailable
            ? "Training is configured, but no dataset submission flow is connected in this interface."
            : trainingReason}{" "}
          Profiles and verified base-image review can still be saved.
        </p>
      </div>
      {error ? (
        <Empty title="Personas are unavailable" description={error}>
          <Button onClick={() => void loadPersonas()}>Try again</Button>
        </Empty>
      ) : loading ? (
        <div className="surface" role="status">
          Loading workspace personas…
        </div>
      ) : personas.length ? (
        <div className="list-surface">
          {personas.map((persona) => (
            <div className="info-row" key={persona.id}>
              <div>
                <strong>{persona.name}</strong>
                <p>
                  {persona.attributes.gender} · age {persona.attributes.age} ·
                  version {persona.version}
                </p>
                {persona.attributes.details && (
                  <p>{persona.attributes.details}</p>
                )}
                <small>
                  {persona.baseMediaId
                    ? `Base image · ${persona.baseMediaId}`
                    : "No reviewed base image"}
                </small>
              </div>
              <span className="tag">Training action unavailable</span>
            </div>
          ))}
        </div>
      ) : (
        <Empty
          title="No saved personas"
          description="Create a workspace persona profile. Training and generated base images are disabled until those integrations are configured."
        >
          <Button className="dark" onClick={() => setOpen(true)}>
            <Icon name="plus" /> New influencer
          </Button>
        </Empty>
      )}
      {open && (
        <Modal title="New influencer" drawer onClose={() => setOpen(false)}>
          <form onSubmit={(event) => void savePersona(event)}>
            <p>
              Save a persona profile and optionally attach an uploaded, verified
              base image. No training job or generated image will be created.
            </p>
            <div className="form-grid">
              <label>
                Name
                <input
                  required
                  maxLength={120}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label>
                Gender
                <select
                  required
                  value={gender}
                  onChange={(event) => setGender(event.target.value)}
                >
                  <option value="">Select…</option>
                  <option>Woman</option>
                  <option>Man</option>
                  <option>Non-binary</option>
                </select>
              </label>
              <label>
                Age · {age}
                <input
                  type="range"
                  min="18"
                  max="60"
                  value={age}
                  onChange={(event) => setAge(Number(event.target.value))}
                />
              </label>
              <label>
                Base image source
                <select
                  value={source}
                  onChange={(event) => {
                    setSource(event.target.value);
                    setBaseMedia(null);
                  }}
                >
                  <option>Upload your own</option>
                  <option>Pick from gallery</option>
                  <option disabled>Generate base image · unavailable</option>
                </select>
              </label>
            </div>
            {source === "Upload your own" ? (
              <UploadArea
                label={
                  uploading ? "Uploading and verifying…" : "Upload base image"
                }
                accept="image/jpeg,image/png,image/webp"
                onFiles={onBaseUpload}
              />
            ) : (
              <div className="list-surface">
                {baseMediaList.length ? (
                  baseMediaList.map((item) => (
                    <label className="info-row" key={item.id}>
                      <input
                        type="radio"
                        name="persona-base"
                        checked={baseMedia?.id === item.id}
                        onChange={() => setBaseMedia(item)}
                      />
                      <span>
                        Verified image · {item.mimeType} · version{" "}
                        {item.version}
                      </span>
                    </label>
                  ))
                ) : (
                  <p>
                    No verified persona base images are available in this
                    workspace.
                  </p>
                )}
              </div>
            )}
            <label>
              Additional details
              <textarea
                rows={4}
                maxLength={2000}
                value={details}
                onChange={(event) => setDetails(event.target.value)}
                placeholder="Optional appearance or character details"
              />
            </label>
            {formError && (
              <div className="inline-notice" role="alert">
                {formError}
              </div>
            )}
            <div className="modal-actions">
              <Button onClick={() => setOpen(false)}>Cancel</Button>
              <Button
                type="submit"
                className="dark"
                disabled={saving || uploading || !name.trim() || !gender}
              >
                {saving ? "Saving…" : "Save persona"}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

type StudioPersona = {
  id: string;
  name: string;
  version: number;
  baseMediaId?: string | null;
  attributes: {
    gender?: string;
    age?: number;
    details?: string;
    source?: string;
  };
};

function apiMessage(error: unknown) {
  return error instanceof Error
    ? error.message
    : "Creative API request failed.";
}

function formatForKey(key: string) {
  const format = formats.find((item) => item.slug === key);
  return format?.name ?? key;
}

function findCapability(capabilities: CreativeCapability[], format: Format) {
  if (format.slug === "ai?tab=images" || format.slug === "ai?tab=videos") {
    const modeKey = format.slug === "ai?tab=images" ? "ai:image" : "ai:video";
    return capabilities.find(
      (capability) =>
        capability.formatKey === "ai" && capability.modeKey === modeKey,
    );
  }
  return capabilities.find(
    (capability) => capability.formatKey === format.slug,
  );
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? "date unavailable"
    : date.toLocaleString();
}

function WorkspaceVideo({ src, label }: { src: string; label: string }) {
  // biome-ignore lint/a11y/useMediaCaption: The workspace media API has no transcript or caption resource.
  return <video src={src} controls aria-label={label} />;
}
