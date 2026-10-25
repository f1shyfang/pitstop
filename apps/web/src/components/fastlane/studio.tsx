"use client";
import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  type CreativeMediaRecord,
  uploadCreativeMedia,
  useWorkspace,
  useWorkspaceApi,
  workspaceScopeKey,
} from "@/modules/creative/client/workspace-client";
import { StudioBuilder } from "@/modules/creative/presentation/studio-builder";
import { UploadArea } from "./app";
import { type Format, formats, studioTabs } from "./data";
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
};

type CreativeCapability = {
  formatKey: string;
  modeKey: string;
  available: boolean;
  reason?: string;
  models?: { id: string; label: string; operation: "image" | "video" }[];
  options?: string[];
};

type StudioMediaSet = {
  id: string;
  name: string;
  mediaType: "image" | "video";
  version: number;
  members: { mediaId: string; mediaVersion: number; position: number }[];
};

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
  const [creatives, setCreatives] = useState<StudioCreative[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [selected, setSelected] = useState<StudioCreative | null>(null);
  const loadCreatives = useCallback(async () => {
    setListLoading(true);
    try {
      const result = await api.request<{ creatives: StudioCreative[] }>(
        "/api/workspaces/:workspaceId/creative/creatives?limit=100",
      );
      setCreatives(Array.isArray(result.creatives) ? result.creatives : []);
      setListError("");
    } catch (error) {
      setCreatives([]);
      setListError(apiMessage(error));
    } finally {
      setListLoading(false);
    }
  }, [api]);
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
          creatives={creatives}
          loading={listLoading}
          error={listError}
          onSelect={setSelected}
          onRefresh={loadCreatives}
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
          post={selected}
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
      .request<CreativeCapability[]>(
        "/api/workspaces/:workspaceId/creative/capabilities",
      )
      .then((result) => {
        if (!alive) return;
        setCapabilities(Array.isArray(result) ? result : []);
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
}: {
  creatives: StudioCreative[];
  loading: boolean;
  error: string;
  onSelect: (creative: StudioCreative) => void;
  onRefresh: () => void;
}) {
  const api = useWorkspaceApi();
  const [format, setFormat] = useState("All formats");
  const [search, setSearch] = useState("");
  const [show, setShow] = useState(24);
  const [media, setMedia] = useState<CreativeMediaRecord[]>([]);
  const [mediaError, setMediaError] = useState("");
  const [mediaLoading, setMediaLoading] = useState(true);
  const [mediaMessage, setMediaMessage] = useState("");
  const [uploading, setUploading] = useState(false);
  const [sets, setSets] = useState<StudioMediaSet[]>([]);
  const [setError, setSetError] = useState("");
  const [setModal, setSetModal] = useState(false);
  const [setSaving, setSetSaving] = useState(false);
  const [preview, setPreview] = useState<Record<string, string>>({});
  const [previewError, setPreviewError] = useState("");
  const [setType, setSetType] = useState<"image" | "video">("image");
  const loadMedia = useCallback(async () => {
    setMediaLoading(true);
    try {
      const result = await api.request<{ media: CreativeMediaRecord[] }>(
        "/api/workspaces/:workspaceId/creative/media?limit=100",
      );
      setMedia(Array.isArray(result.media) ? result.media : []);
      setMediaError("");
    } catch (requestError) {
      setMedia([]);
      setMediaError(apiMessage(requestError));
    } finally {
      setMediaLoading(false);
    }
  }, [api]);
  const loadSets = useCallback(async () => {
    try {
      const result = await api.request<{ sets: StudioMediaSet[] }>(
        "/api/workspaces/:workspaceId/creative/sets?limit=100",
      );
      setSets(Array.isArray(result.sets) ? result.sets : []);
      setSetError("");
    } catch (requestError) {
      setSets([]);
      setSetError(apiMessage(requestError));
    }
  }, [api]);
  useEffect(() => {
    void loadMedia();
    void loadSets();
  }, [loadMedia, loadSets]);
  const filtered = creatives.filter((creative) => {
    const formatMatches =
      format === "All formats" || formatForKey(creative.formatKey) === format;
    return (
      formatMatches &&
      `${creative.title} ${creative.formatKey}`
        .toLowerCase()
        .includes(search.toLowerCase())
    );
  });
  const readyMedia = media.filter((item) => item.status === "ready");
  const onUpload = async (files: File[]) => {
    setMediaMessage("");
    setUploading(true);
    for (const file of files) {
      try {
        await uploadCreativeMedia(api, file, "library");
      } catch (uploadError) {
        setMediaMessage(apiMessage(uploadError));
        break;
      }
    }
    setUploading(false);
    await loadMedia();
  };
  const loadPreview = async (item: CreativeMediaRecord) => {
    setPreviewError("");
    try {
      const result = await api.request<{ url: string }>(
        `/api/workspaces/:workspaceId/creative/media/${encodeURIComponent(item.id)}/access`,
      );
      if (!result.url) throw new Error("No authorized preview is available.");
      setPreview((current) => ({ ...current, [item.id]: result.url }));
    } catch (previewRequestError) {
      setPreviewError(apiMessage(previewRequestError));
    }
  };
  const createSet = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const mediaIds = readyMedia
      .filter(
        (item) =>
          item.mediaType === setType && form.get(`media-${item.id}`) === "on",
      )
      .map((item) => item.id);
    setSetSaving(true);
    try {
      await api.request("/api/workspaces/:workspaceId/creative/sets", {
        method: "POST",
        body: JSON.stringify({
          name: String(form.get("name") || ""),
          mediaType: setType,
          members: readyMedia
            .filter(
              (item) =>
                item.mediaType === setType && mediaIds.includes(item.id),
            )
            .map((item, position) => ({
              mediaId: item.id,
              mediaVersion: item.version,
              position,
            })),
        }),
      });
      setSetModal(false);
      await loadSets();
    } catch (requestError) {
      setSetError(apiMessage(requestError));
    } finally {
      setSetSaving(false);
    }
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
      ) : filtered.length ? (
        <PostGrid creatives={filtered.slice(0, show)} onSelect={onSelect} />
      ) : (
        <Empty
          title="No saved drafts"
          description="Saved Creative drafts will appear here. No demo posts are copied into this workspace."
        />
      )}
      {filtered.length > show && (
        <Button onClick={() => setShow(show + 24)}>Show more</Button>
      )}
      <section className="studio-section">
        <div className="split-heading">
          <div>
            <h2 className="label">Media</h2>
            <p>Only verified workspace files can be selected for a draft.</p>
          </div>
          <Button
            onClick={() => void loadMedia()}
            disabled={mediaLoading || uploading}
          >
            Refresh
          </Button>
        </div>
        <UploadArea
          label={uploading ? "Uploading and verifying…" : "Upload"}
          onFiles={onUpload}
        />
        {mediaMessage && (
          <div className="inline-notice" role="alert">
            {mediaMessage}
          </div>
        )}
        {mediaError ? (
          <Empty title="Media is unavailable" description={mediaError} />
        ) : mediaLoading ? (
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
        ) : (
          <Empty
            title="No verified media"
            description="Uploaded files appear after server-side verification."
          />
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
          <Button
            onClick={() => setSetModal(true)}
            disabled={!readyMedia.length}
          >
            New set
          </Button>
        </div>
        {setError ? (
          <Empty title="Media sets are unavailable" description={setError} />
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
              </div>
            ))}
          </div>
        ) : (
          <Empty
            title="No media sets"
            description="Create a set from verified files to select it in a supported builder."
          />
        )}
      </section>
      <section className="studio-section">
        <h2 className="label">Inspiration</h2>
        <Empty
          title="Inspiration is unavailable"
          description="No authorized Intelligence sources are connected to this workspace."
        />
      </section>
      {setModal && (
        <Modal title="New media set" onClose={() => setSetModal(false)}>
          <form onSubmit={(event) => void createSet(event)}>
            <label>
              Set name
              <input
                name="name"
                required
                maxLength={200}
                placeholder="Give your set a name"
              />
            </label>
            <label>
              Media type
              <select
                value={setType}
                onChange={(event) =>
                  setSetType(event.target.value as "image" | "video")
                }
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
                    <input type="checkbox" name={`media-${item.id}`} />
                    <span>Media {item.id}</span>
                  </label>
                ))}
            </div>
            <Button type="submit" className="dark" disabled={setSaving}>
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
            Draft · no generated output
          </div>
          <span className="post-title">
            {formatForKey(creative.formatKey)} · {creative.title}
          </span>
          <small>Draft · updated {formatDate(creative.createdAt)}</small>
        </button>
      ))}
    </div>
  );
}
function PostDetail({
  post,
  onClose,
  api,
  onSaved,
  notify,
}: {
  post: StudioCreative;
  onClose: () => void;
  api: ReturnType<typeof useWorkspaceApi>;
  onSaved: () => void;
  notify: (s: string) => void;
}) {
  const [script, setScript] = useState("");
  const [mode, setMode] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const saveRevision = async () => {
    setSaving(true);
    setError("");
    try {
      await api.request(
        `/api/workspaces/:workspaceId/creative/creatives/${encodeURIComponent(post.id)}/variants`,
        {
          method: "POST",
          body: JSON.stringify({
            input: { prompt: script.trim() },
            script: script.trim(),
            language: "en",
          }),
        },
      );
      notify("Draft revision saved to this workspace.");
      onSaved();
      setMode("");
    } catch (saveError) {
      setError(apiMessage(saveError));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      title={`${formatForKey(post.formatKey)} · ${post.title}`}
      onClose={onClose}
      wide
    >
      <div className="post-detail">
        <div className="post-preview">
          <div className="reference-image extracted-media">
            No generated output
          </div>
          <p className="muted">
            This saved creative is a draft. Generated media appears here after
            verified output is committed.
          </p>
        </div>
        <div className="post-controls">
          <p className="muted">Draft · version {post.version}</p>
          <div className="inline wrap">
            <Button disabled title="Publishing integration is not connected">
              Schedule post
            </Button>
            <Button onClick={() => setMode(mode === "edit" ? "" : "edit")}>
              New script revision
            </Button>
            <Button disabled title="A verified output is not available">
              Download
            </Button>
            <Button disabled title="Archive API is not connected">
              Archive
            </Button>
          </div>
          {mode === "edit" && (
            <div className="form-panel">
              <label>
                New script revision
                <textarea
                  rows={5}
                  maxLength={10_000}
                  value={script}
                  onChange={(event) => setScript(event.target.value)}
                  placeholder="Write a new script. This creates a new draft revision and keeps the prior one."
                />
              </label>
              <Button
                className="dark"
                disabled={saving || script.trim().length < 1}
                onClick={() => void saveRevision()}
              >
                {saving ? "Saving…" : "Save new revision"}
              </Button>
            </div>
          )}
          {error && (
            <div className="inline-notice" role="alert">
              {error}
            </div>
          )}
          <div className="inline-notice">
            No Publishing placement or generation result is attached to this
            draft.
          </div>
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
