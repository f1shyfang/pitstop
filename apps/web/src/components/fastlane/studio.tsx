"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Composer, UploadArea } from "./app";
import {
  type Format,
  formats,
  studioTabs,
} from "./data";
import {
  Button,
  DotText,
  Empty,
  Icon,
  Modal,
  Notice,
  PageHeader,
  Pills,
  ReferenceImage,
  Tabs,
} from "./ui";
import {
  type CreativeMediaRecord,
  useWorkspace,
  useWorkspaceApi,
  uploadCreativeMedia,
} from "@/modules/creative/client/workspace-client";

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

export function Studio({
  path,
  notify,
}: {
  path: string;
  notify: (s: string) => void;
}) {
  const api = useWorkspaceApi();
  const workspace = useWorkspace();
  const [creatives, setCreatives] = useState<StudioCreative[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [selected, setSelected] = useState<StudioCreative | null>(null);
  const loadCreatives = async () => {
    setListLoading(true);
    try {
      const result = await api.request<StudioCreative[]>(
        "/api/creative/creatives?limit=100",
      );
      setCreatives(Array.isArray(result) ? result : []);
      setListError("");
    } catch (error) {
      setCreatives([]);
      setListError(apiMessage(error));
    } finally {
      setListLoading(false);
    }
  };
  useEffect(() => {
    void loadCreatives();
  }, [api]);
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
            <h2>What should Relay make for harbourhack?</h2>
            <p>
              Tell him, or pick an ad, a format or a trending post below. He
              shows the price before anything is made.
            </p>
            <div className="studio-composer">
              <Notice />
              <Composer large />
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
            <h2>
              Content formats
            </h2>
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
              <div className="surface" role="status">Loading workspace drafts…</div>
            ) : creatives.length ? (
              <PostGrid creatives={creatives.slice(0, 6)} onSelect={setSelected} />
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
  const [filter, setFilter] = useState("All 46");
  const [search, setSearch] = useState("");
  const list = formats.filter(
    (f) =>
      (filter !== "Needs something 7" || f.needs) &&
      (filter !== "Ready for harbourhack 39" || !f.needs) &&
      `${f.name} ${f.description}`.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <>
      {!overview && (
        <div className="filter-bar">
          <Pills
            items={["All 46", "Ready for harbourhack 39", "Needs something 7"]}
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
      <p className="muted small">
        Generated video estimates assume a 15-second post; the cost follows the
        video&apos;s length.
      </p>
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
                  <FormatCard format={f} key={f.slug} />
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
function FormatCard({ format: f }: { format: Format }) {
  return (
    <Link className="format-card" href={`/studio/create/${f.slug}`}>
      <ReferenceImage kind="formats" index={f.preview} />
      <div className="format-copy">
        <h3>{f.name}</h3>
        <p>{f.description}</p>
        <span className="credit-stamp">
          {f.credits >= 240 ? "About " : f.credits <= 2 ? "From " : ""}
          {f.credits} credits{" "}
          {f.slug === "character-swap" ? "a second" : "a post"}
        </span>
        {f.needs && <small>Needs {f.needs}</small>}
      </div>
    </Link>
  );
}
function Library({
  posts,
  onSelect,
}: {
  posts: Post[];
  onSelect: (p: Post) => void;
}) {
  const [format, setFormat] = useState("All formats");
  const [status, setStatus] = useState("All");
  const [search, setSearch] = useState("");
  const [show, setShow] = useState(24);
  const [setModal, setSetModal] = useState("");
  const [sets, setSets] = useStored("sets", [
    "Entrepreneur / Hustle",
    "Friendship / Community",
    "Coding / Developer",
    "Study / Productivity",
    "Artificial Intelligence (AI)",
    "Low Exposure Aesthetics",
  ]);
  const filtered = posts.filter(
    (p) =>
      (format === "All formats" || p.format === format) &&
      (status === "All" || p.status === status) &&
      `${p.title} ${p.caption}`.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <>
      <div className="filter-bar">
        <Pills
          items={["All formats", "Video", "Slideshow", "Image"]}
          value={format}
          onChange={setFormat}
        />
        <Pills
          items={["All", "Ready", "Scheduled", "Posted", "Building", "Failed"]}
          value={status}
          onChange={setStatus}
        />
      </div>
      <input
        className="library-search"
        type="search"
        aria-label="Search the Library"
        placeholder="Search titles, copy and captions"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {filtered.length ? (
        <PostGrid posts={filtered.slice(0, show)} onSelect={onSelect} />
      ) : (
        <Empty
          title="No posts found"
          description="Try another format, status or search."
        />
      )}
      {filtered.length > show && (
        <Button onClick={() => setShow(show + 24)}>Show more</Button>
      )}
      <section className="studio-section">
        <h2 className="label">Media</h2>
        <p>0 MB of 500 MB storage used on the free tier</p>
        <UploadArea label="Upload" />
      </section>
      <section className="studio-section">
        <div className="split-heading">
          <div>
            <h2 className="label">Sets</h2>
            <p>
              Bundles of your media that a slideshow or video build can draw
              from.
            </p>
          </div>
          <div className="inline">
            <Button onClick={() => setSetModal("New slideshow set")}>
              New slideshow set
            </Button>
            <Button onClick={() => setSetModal("New video set")}>
              New video set
            </Button>
            <Button onClick={() => setSetModal("Add curated sets")}>
              Add curated sets
            </Button>
          </div>
        </div>
        <div className="list-surface">
          {sets.map((name, i) => (
            <div className="info-row" key={name}>
              <div>
                <strong>{name}</strong>
                <p>Slideshow · curated</p>
              </div>
              <Button onClick={() => setSets(sets.filter((_, n) => n !== i))}>
                Delete
              </Button>
            </div>
          ))}
        </div>
      </section>
      <section className="studio-section">
        <h2 className="label">Inspiration</h2>
        <p>Top posts in EdTech / courses / tutoring / coaching lately.</p>
        <Button href="/settings/billing">Upgrade to see every top post</Button>
      </section>
      {setModal && (
        <Modal title={setModal} onClose={() => setSetModal("")}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              setSets([...sets, String(data.get("name"))]);
              setSetModal("");
            }}
          >
            <label>
              Set name
              <input name="name" required placeholder="Give your set a name" />
            </label>
            <UploadArea />
            <Button type="submit" className="dark">
              Create set
            </Button>
          </form>
        </Modal>
      )}
    </>
  );
}
function PostGrid({
  posts,
  onSelect,
}: {
  posts: Post[];
  onSelect: (p: Post) => void;
}) {
  return (
    <div className="post-grid">
      {posts.map((p) => (
        <button
          className="post-card"
          key={p.id}
          type="button"
          onClick={() => onSelect(p)}
        >
          <ReferenceImage index={p.id} />
          <span className="post-title">
            {p.format} · {p.title}
          </span>
          <small>
            {p.status === "Ready"
              ? "Not scheduled yet"
              : `${p.status} · TikTok · 16 Sep, 1:04 AM`}
          </small>
        </button>
      ))}
    </div>
  );
}
function PostDetail({
  post,
  onClose,
  onSave,
  onDelete,
  notify,
}: {
  post: Post;
  onClose: () => void;
  onSave: (p: Post) => void;
  onDelete: () => void;
  notify: (s: string) => void;
}) {
  const [caption, setCaption] = useState(post.caption);
  const [mode, setMode] = useState("");
  const [feedback, setFeedback] = useState("");
  return (
    <Modal title={`${post.format} · ${post.title}`} onClose={onClose} wide>
      <div className="post-detail">
        <div className="post-preview">
          <ReferenceImage index={post.id} />
          <Button onClick={() => setMode("preview")}>
            <Icon name="play" size={15} /> Preview
          </Button>
        </div>
        <div className="post-controls">
          <p className="muted">
            {post.status === "Ready" ? "Not scheduled yet" : post.status}
          </p>
          <div className="inline wrap">
            <Button onClick={() => setMode("schedule")}>Schedule post</Button>
            <Button onClick={() => setMode("edit")}>Edit</Button>
            <Button href="/home/new">Make changes</Button>
            <Button onClick={() => setMode("download")}>Download</Button>
            <Button onClick={() => setMode("delete")}>Delete</Button>
          </div>
          <label>
            Caption
            <textarea
              rows={5}
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
            />
          </label>
          {caption !== post.caption && (
            <Button
              className="dark"
              onClick={() => {
                onSave({ ...post, caption });
                notify("Caption saved locally");
              }}
            >
              Save caption
            </Button>
          )}
          <p className="label">Feedback</p>
          <Pills
            items={["Good", "Not for us"]}
            value={feedback}
            onChange={setFeedback}
          />
          <p className="label">Posts</p>
          <p>
            {post.status === "Ready"
              ? "Not scheduled anywhere yet."
              : `${post.status} · TikTok @harbourhack`}
          </p>
          {(mode === "schedule" || mode === "edit") && <Notice />}
          {mode === "preview" && (
            <div className="inline-notice">
              This is the captured post preview. The original video is stored in
              the source app.
            </div>
          )}
          {mode === "download" && (
            <div className="inline-notice">
              <p>
                The original video is stored in the source app. You can export
                this post&apos;s caption from the replica.
              </p>
              <Button
                onClick={() => {
                  const a = document.createElement("a");
                  const url = URL.createObjectURL(
                    new Blob([caption], { type: "text/plain" }),
                  );
                  a.href = url;
                  a.download = "slowlane-caption.txt";
                  a.click();
                  URL.revokeObjectURL(url);
                  setMode("");
                }}
              >
                Download caption
              </Button>
            </div>
          )}
          {mode === "delete" && (
            <div className="inline-notice">
              <p>Remove this post from your local library?</p>
              <Button onClick={onDelete} className="danger">
                Delete post
              </Button>{" "}
              <Button onClick={() => setMode("")}>Cancel</Button>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
function Trending() {
  const [tab, setTab] = useState("Trending posts");
  return (
    <section className="studio-section" id="studio-trending">
      <Pills
        items={["Trending posts", "Template trends"]}
        value={tab}
        onChange={setTab}
      />
      <div className="split-heading">
        <div>
          <h2>
            {tab === "Trending posts"
              ? "Remix trending posts"
              : "Template trends"}{" "}
            <span className="tag">60</span>
          </h2>
          <p>Top organic posts in your niche this week</p>
        </div>
        <Button href="/settings/billing">All 60 ›</Button>
      </div>
      <div className="post-grid">
        {initialPosts.slice(0, 6).map((p, i) => (
          <Link
            className="post-card"
            href="/studio/create/slideshow"
            key={p.id}
          >
            <ReferenceImage index={i} />
            <span className="post-title">
              {
                [
                  "Hit follow and tell me: Which AI skill would you want taught for free?",
                  "Struggling to study for long periods of time?",
                  "Day 11 of OpenAI's 28 days",
                  "#study #examseason #studywithme #school",
                  "Everybody’s installing the same Claude skills",
                  "working harder and smarter",
                ][i]
              }
            </span>
            <small>
              {["12.1K", "11.7K", "10K", "929.9K", "628.4K", "100K"][i]} views
            </small>
            <span className="button">Remix · 965 credits</span>
          </Link>
        ))}
      </div>
      <Empty
        title="Inspiration comes with a paid plan"
        description="You can see the first row. Upgrade to browse all 60 trending posts in your niche, and remix any of them."
      >
        <Button href="/settings/billing" className="dark">
          See plans
        </Button>
      </Empty>
    </section>
  );
}
function Builder({
  slug,
  notify,
}: {
  slug: string;
  notify: (s: string) => void;
}) {
  const f = formats.find((f) => f.slug.split("?")[0] === slug) || formats[0];
  const [start, setStart] = useState("Remix a trending one");
  const [mention, setMention] = useState("Yes");
  const [tab, setTab] = useState("Trending");
  const [text, setText] = useState("");
  const [slide, setSlide] = useState(0);
  const [picker, setPicker] = useState(false);
  const query = useSearchParams();
  const queryTab = query.get("tab");
  const [aiTab, setAiTab] = useState(
    queryTab === "videos" ? "Videos" : "Images",
  );
  useEffect(() => {
    setAiTab(queryTab === "videos" ? "Videos" : "Images");
  }, [queryTab]);
  const [ratio, setRatio] = useState("9:16");
  const slideshow = slug === "slideshow";
  const ai = slug === "ai";
  return (
    <>
      <div className="builder-top">
        <Button href="/studio/create">‹ Studio</Button>
        <span>
          <DotText text="610" height={15} /> credits left{" "}
          <Button href="/settings/billing">Buy credits</Button>
        </span>
      </div>
      <PageHeader
        title={ai ? "AI Studio" : f.name}
        description={`${f.description}.`}
      />
      {ai && (
        <Pills items={["Images", "Videos"]} value={aiTab} onChange={setAiTab} />
      )}
      <div className="builder-layout">
        <div className="builder-form">
          {slideshow && (
            <section className="form-panel">
              <h3 className="label">Start from</h3>
              <Pills
                items={["A blank slideshow", "Remix a trending one"]}
                value={start}
                onChange={setStart}
              />
              <p>
                Remix keeps the structure of a slideshow that is already doing
                well and rewrites its words for harbourhack over pictures from
                your sets. It makes no new pictures, so it costs the same as
                saving a slideshow.
              </p>
            </section>
          )}
          {slideshow && start === "Remix a trending one" && (
            <section className="form-panel">
              <h3 className="label">Trending slideshow to remix</h3>
              <p>Weird manager rules that made my team the top performers</p>
              <small>10.1K likes · 223.1K views · 5 slides</small>
              <Button onClick={() => setPicker(true)}>Change</Button>
            </section>
          )}
          {f.needs || slug === "custom" ? (
            <section className="form-panel">
              <h3 className="label">
                {f.needs ? `Choose ${f.needs}` : "Your media"}
              </h3>
              <UploadArea />
            </section>
          ) : null}
          {!slideshow && (
            <section className="form-panel">
              <label>
                {ai ? "Prompt" : "What should this post say?"}
                <textarea
                  rows={5}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder={
                    ai
                      ? "Describe the image you want to make"
                      : "Write your script or describe your idea"
                  }
                />
              </label>
              {ai && (
                <>
                  <label>
                    Model
                    <select defaultValue="Flux">
                      <option>Flux</option>
                      <option>GPT Image</option>
                      <option>Seedream</option>
                    </select>
                  </label>
                  <p className="control-label">Aspect ratio</p>
                  <Pills
                    items={["9:16", "1:1", "16:9"]}
                    value={ratio}
                    onChange={setRatio}
                  />
                  <UploadArea label="Add a reference" accept="image/*" />
                </>
              )}
            </section>
          )}
          <section className="form-panel">
            <h3 className="label">Mention harbourhack</h3>
            <Pills
              items={["Yes", "No"]}
              value={mention}
              onChange={setMention}
            />
            <p>
              Yes works harbourhack into the {slideshow ? "slides" : "post"}. No
              keeps it as pure value content.
            </p>
          </section>
          {slideshow ? (
            <section className="form-panel">
              <label>
                Steer it <small>(optional)</small>
                <textarea
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  rows={4}
                  placeholder="What should this slideshow be about?"
                />
              </label>
            </section>
          ) : (
            <section className="form-panel">
              <label>
                Language
                <select>
                  <option>English</option>
                  <option>Spanish</option>
                  <option>French</option>
                  <option>German</option>
                </select>
              </label>
              <label>
                Duration
                <select>
                  <option>15 seconds</option>
                  <option>30 seconds</option>
                  <option>60 seconds</option>
                </select>
              </label>
              <label>
                Caption style
                <select>
                  <option>Classic</option>
                  <option>Outline</option>
                  <option>Yellow Pop</option>
                  <option>Off</option>
                </select>
              </label>
            </section>
          )}
          <section className="form-panel">
            <p>Charged when you save or schedule</p>
            <h2>{f.credits} credits</h2>
            <p>610 credits now, {610 - f.credits} after this one</p>
            <p className="orange">
              Plan ended. <Link href="/settings/billing">Pick a plan</Link>
            </p>
            <Button disabled className="dark">
              Generate{" "}
              {slideshow ? "slideshow" : ai ? aiTab.toLowerCase() : "video"}
            </Button>
          </section>
        </div>
        <section className="builder-preview form-panel">
          <div className="split-heading">
            <Pills
              items={["Trending", "Your result"]}
              value={tab}
              onChange={setTab}
            />
            <small>Your result appears here after you generate</small>
          </div>
          {tab === "Your result" ? (
            <Empty
              title="Your result"
              description="Generate a post to see your result here."
            />
          ) : (
            <>
              <div className="trending-preview">
                <div className="slide-preview">
                  <ReferenceImage
                    kind={slideshow ? "slideshow" : "formats"}
                    index={f.preview}
                  />
                  <span className="remixing-tag">Remixing this</span>
                  {slide > 0 && (
                    <div className="slide-overlay">
                      <strong>
                        {
                          [
                            "",
                            "Give your team room to try",
                            "Focus on the work that matters",
                            "Build something worth sharing",
                            "Make your next move count",
                          ][slide]
                        }
                      </strong>
                    </div>
                  )}
                  <div className="slide-controls">
                    <Button onClick={() => setSlide((slide + 4) % 5)}>‹</Button>
                    <span>{slide + 1} / 5</span>
                    <Button onClick={() => setSlide((slide + 1) % 5)}>›</Button>
                  </div>
                </div>
                <div>
                  <h2>A trending post</h2>
                  <div className="inline wrap">
                    <span className="tag">B2B App</span>
                    <span className="tag">B2B SaaS/Platform</span>
                    <span className="tag">B2C App</span>
                  </div>
                  <dl>
                    <dt>Likes</dt>
                    <dd>10.1K</dd>
                    <dt>Views</dt>
                    <dd>223.1K</dd>
                    <dt>Slides</dt>
                    <dd>5</dd>
                  </dl>
                </div>
              </div>
              <h3 className="label">More trending</h3>
              <div className="trending-mini">
                {[0, 1, 2, 3].map((i) => (
                  <button
                    type="button"
                    onClick={() => {
                      setSlide(i);
                      notify("Trending preview selected");
                    }}
                    key={i}
                  >
                    <ReferenceImage index={i} />
                  </button>
                ))}
              </div>
            </>
          )}
        </section>
      </div>
      {picker && (
        <Modal
          title="Trending slideshows"
          wide
          onClose={() => setPicker(false)}
        >
          <div className="trending-mini">
            {[0, 1, 2, 3, 4].map((i) => (
              <button
                type="button"
                key={i}
                onClick={() => {
                  setSlide(i);
                  setPicker(false);
                }}
              >
                <ReferenceImage index={i} />
                <span>Select this post</span>
              </button>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}
function Influencers({ notify }: { notify: (s: string) => void }) {
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  const [source, setSource] = useState("Generate base image");
  const [age, setAge] = useState(25);
  const [name, setName] = useState("");
  const [gender, setGender] = useState("");
  const [step, setStep] = useState(1);
  return (
    <>
      <div className="builder-top">
        <Button href="/studio">‹ Studio</Button>
        <span>
          <DotText text="610" height={15} /> credits left{" "}
          <Button href="/settings/billing">Buy credits</Button>
        </span>
      </div>
      <PageHeader
        title="Influencers"
        description="People who front your posts with the same face every time."
      >
        <Button className="dark" onClick={() => setOpen(true)}>
          <Icon name="plus" /> New influencer
        </Button>
      </PageHeader>
      <div className="inline-notice split-heading">
        <Icon name="info" />
        <p>
          Influencers keeps the same person across your posts. Train a character
          once, then make images and videos of them.
          {more &&
            " Give your influencer a name, choose their traits, and use the same person in every new post."}
        </p>
        <Button onClick={() => setMore(!more)}>
          Show {more ? "less" : "more"}
        </Button>
      </div>
      <Empty
        title="Make your first influencer"
        description="Pick a few traits and Relay trains a person who keeps the same face in every image and video you make of them."
      >
        <Button className="dark" onClick={() => setOpen(true)}>
          <Icon name="plus" /> New influencer
        </Button>
      </Empty>
      {open && (
        <Modal
          title={`New influencer (${step}/4)`}
          drawer
          onClose={() => setOpen(false)}
        >
          <div className="steps">
            {[1, 2, 3, 4].map((i) => (
              <span className={step === i ? "current" : ""} key={i}>
                {i}
              </span>
            ))}
            <span className="tag">610 credits</span>
          </div>
          <Pills
            items={[
              "Generate base image",
              "Upload your own",
              "Pick from gallery",
            ]}
            value={source}
            onChange={setSource}
          />
          <p>
            Describe your character. We&apos;ll generate a base image as soon as
            you continue <span className="tag">4 credits</span>, then creating
            the influencer takes 984 credits.
          </p>
          <div className="form-grid">
            <label>
              Name
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              Gender
              <select
                value={gender}
                onChange={(e) => setGender(e.target.value)}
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
                onChange={(e) => setAge(Number(e.target.value))}
              />
            </label>
            <label>
              Ethnicity
              <input />
            </label>
          </div>
          {source === "Upload your own" && <UploadArea accept="image/*" />}
          {source === "Pick from gallery" && (
            <div className="trending-mini">
              {[0, 1, 2].map((i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => notify("Reference selected")}
                >
                  <ReferenceImage index={i} />
                </button>
              ))}
            </div>
          )}
          <label>
            Additional details (optional)
            <textarea
              rows={4}
              placeholder="e.g. freckles, athletic build, curly red hair"
            />
          </label>
          {step === 2 && <Notice />}
          <div className="modal-actions">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              className="dark"
              disabled={!name || !gender}
              onClick={() => {
                setStep(2);
                notify(
                  "A restored plan is required to generate the base image",
                );
              }}
            >
              Next
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
