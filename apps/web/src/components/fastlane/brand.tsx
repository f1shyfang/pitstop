"use client";
import { useEffect, useRef, useState } from "react";
import { InfoRow, UploadArea } from "./app";
import { brandFields, brandTabs } from "./data";
import { uploadCreativeMedia, useWorkspace, useWorkspaceApi } from "@/modules/creative/client/workspace-client";
import {
  Button,
  Empty,
  Icon,
  Modal,
  PageHeader,
  Pills,
  Tabs,
  useStored,
} from "./ui";
export const initialCompetitors = [
  { name: "MHacks", site: "michigandaily.com", description: "" },
  { name: "Treehacks", site: "treehacks.com", description: "" },
  {
    name: "Cognitivo AI Industry Training & Hackathon",
    site: "cognitivo.com.au",
    description:
      "Cognitivo's three-day program combines industry training with a hackathon for software engineers and technical people who want to build and compete.",
  },
  {
    name: "Western Sydney Tech Innovators",
    site: "hack-eng.sydney.edu.au",
    description:
      "Western Sydney Tech Innovators runs an AI innovation hackathon focused on designing, building and launching, making it a relevant local option for aspiring entrepreneurs wanting an intensive build event.",
  },
];
export function Brand({
  path,
  notify,
}: {
  path: string;
  notify: (s: string) => void;
}) {
  return (
    <>
      <PageHeader title="Brand" />
      <Tabs items={brandTabs} current={path} />
      {path === "/brand" ? (
        <Profile notify={notify} />
      ) : path === "/brand/competitors" ? (
        <Competitors notify={notify} />
      ) : path === "/brand/products" ? (
        <Products notify={notify} />
      ) : (
        <>
          <h2 className="label">
            {path.endsWith("demo-videos") ? "Demo videos" : "Photos and videos"}
          </h2>
          <p>
            {path.endsWith("demo-videos")
              ? "A demo video is a short clip of your product in use. Relay opens it with a hook to make video hook posts."
              : "Your logo, product photos, past ads and footage. Relay sorts each file. Change any it got wrong."}
          </p>
          <MediaUpload
            kind={path.endsWith("demo-videos") ? "demo" : "photos"}
          />
        </>
      )}
    </>
  );
}
function Profile({ notify }: { notify: (s: string) => void }) {
  const initial = Object.fromEntries(brandFields.flatMap((g) => g.fields));
  const [values, setValues] = useStored<Record<string, string>>(
    "brand",
    initial,
  );
  const [edit, setEdit] = useState("");
  const [draft, setDraft] = useState("");
  const [offer, setOffer] = useStored("offer", { text: "", date: "" });
  const [offerDraft, setOfferDraft] = useState(offer.text);
  const [date, setDate] = useState(offer.date);
  const [pronunciation, setPronunciation] = useStored(
    "pronunciation",
    "Har-bor-hak",
  );
  return (
    <>
      <p className="brand-intro">
        Relay reads these before making anything. Change one here, or ask Relay
        in a thread.
      </p>
      {brandFields.map((group) => (
        <section className="brand-group" key={group.title}>
          <h2 className="label">{group.title}</h2>
          <div className="surface field-list">
            {group.title === "Proof" && (
              <p className="field-note">
                Real words and numbers Relay may print. It never invents a
                review, a figure or a date.
              </p>
            )}
            {group.fields.map(([name]) => (
              <button
                className="brand-field"
                type="button"
                key={name}
                onClick={() => {
                  setEdit(name);
                  setDraft(values[name]);
                }}
              >
                <span>{name}</span>
                <span>{values[name]}</span>
                <Icon name="down" size={15} />
              </button>
            ))}
          </div>
        </section>
      ))}
      <section className="brand-group">
        <h2 className="label">Tone and voice</h2>
        <div className="surface">
          <p className="field-note">
            Every caption, script and remix Relay writes follows these.
          </p>
          <Rules type="Do" />
          <Rules type="Don't" />
        </div>
      </section>
      <section className="surface section-space">
        <h2>Current promotion</h2>
        <p>
          Relay uses your exact words when an original ad has a promotion. You
          can change or remove them on each remix.
        </p>
        <p>{offer.text ? offer.text : "No promotion saved."}</p>
        <label>
          Your current offer
          <input
            value={offerDraft}
            onChange={(e) => setOfferDraft(e.target.value)}
          />
        </label>
        <label>
          Last day, optional
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <div className="inline">
          <Button
            className="dark"
            disabled={!offerDraft}
            onClick={() => {
              setOffer({ text: offerDraft, date });
              notify("Offer saved locally");
            }}
          >
            Save offer
          </Button>
          <Button
            onClick={() => {
              setOffer({ text: "", date: "" });
              setOfferDraft("");
              setDate("");
              notify("Offer cleared");
            }}
          >
            No offer
          </Button>
        </div>
      </section>
      <section className="surface section-space">
        <h2>How Relay says your names</h2>
        <p>
          Videos with a voice say each name this way. Check it, write it
          yourself, or record it.
        </p>
        <InfoRow
          title="harbourhack"
          description={`Relay suggests saying it like ${pronunciation} (HAR rhymes with car and far, never with hair). Right?`}
        >
          <Button onClick={() => notify("Pronunciation confirmed locally")}>
            Yes
          </Button>
          <Button
            onClick={() => {
              setEdit("Pronunciation");
              setDraft(pronunciation);
            }}
          >
            Edit
          </Button>
          <PronunciationAudio />
        </InfoRow>
      </section>
      <section className="surface section-space">
        <h2>Website</h2>
        <InfoRow
          title={values.Website || "https://harbourhack.com"}
          description="The site Relay reads to learn what you sell."
        >
          <Button
            onClick={() => {
              setEdit("Website");
              setDraft(values.Website || "https://harbourhack.com");
            }}
          >
            Edit website
          </Button>
          <Button
            onClick={() =>
              notify("Refreshing the profile requires the Slowlane service")
            }
          >
            Refresh brand profile
          </Button>
        </InfoRow>
      </section>
      {edit && (
        <Modal title={edit} onClose={() => setEdit("")}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (edit === "Pronunciation") setPronunciation(draft);
              else setValues({ ...values, [edit]: draft });
              setEdit("");
              notify("Brand details saved locally");
            }}
          >
            <label>
              {edit}
              <textarea
                rows={5}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
            </label>
            <div className="modal-actions">
              <Button onClick={() => setEdit("")}>Cancel</Button>
              <Button className="dark" type="submit">
                Save
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
function Rules({ type }: { type: string }) {
  const [rules, setRules] = useStored<string[]>(
    `rules:${type}`,
    type === "Do" ? [] : ["Don't mention companys"],
  );
  const [text, setText] = useState("");
  return (
    <div className="rules">
      <div className="split-heading">
        <span>{type}</span>
        <small>{rules.length} of 10</small>
      </div>
      {!rules.length && <p className="muted">None yet</p>}
      {rules.map((rule, i) => (
        <div className="info-row" key={rule}>
          <span>{rule}</span>
          <button
            className="icon-button"
            aria-label={`Remove ${type}: ${rule}`}
            type="button"
            onClick={() => setRules(rules.filter((_, n) => i !== n))}
          >
            <Icon name="close" size={17} />
          </button>
        </div>
      ))}
      <form
        className="inline"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim() && rules.length < 10) {
            setRules([...new Set([...rules, text.trim()])]);
            setText("");
          }
        }}
      >
        <input
          aria-label={`Add a ${type.toLowerCase()} rule`}
          placeholder={
            type === "Do"
              ? "Add a do, like Keep it casual"
              : "Add a don't, like No emojis"
          }
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <Button type="submit" disabled={!text.trim() || rules.length >= 10}>
          Add
        </Button>
      </form>
    </div>
  );
}
export function Competitors({ notify }: { notify: (s: string) => void }) {
  const [competitors, setCompetitors] = useStored(
    "competitors",
    initialCompetitors,
  );
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(-1);
  const [name, setName] = useState("");
  const [site, setSite] = useState("");
  const close = () => {
    setOpen(false);
    setSelected(-1);
    setName("");
    setSite("");
  };
  return (
    <>
      <div className="split-heading">
        <h2>
          Competitors <span className="tag">{competitors.length}</span>
        </h2>
        <Button onClick={() => setOpen(true)}>
          <Icon name="plus" size={16} /> Add
        </Button>
      </div>
      <div className="surface field-list">
        {competitors.map((c, i) => (
          <button
            className="competitor-row"
            key={c.site}
            type="button"
            onClick={() => {
              setSelected(i);
              setName(c.name);
              setSite(c.site);
              setOpen(true);
            }}
          >
            <span className="competitor-avatar">{c.name.slice(0, 2)}</span>
            <span>
              <strong>{c.name}</strong>
              <small>{c.site}</small>
              {c.description && <p>{c.description}</p>}
            </span>
            <Icon name="chevron" size={16} />
          </button>
        ))}
      </div>
      {open && (
        <Modal
          title={selected >= 0 ? "Competitor" : "Add a competitor"}
          onClose={close}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const updated = {
                name,
                site,
                description:
                  selected >= 0 ? competitors[selected].description : "",
              };
              setCompetitors(
                selected >= 0
                  ? competitors.map((c, i) => (i === selected ? updated : c))
                  : [...competitors, updated],
              );
              notify("Competitor saved locally");
              close();
            }}
          >
            <p>
              Add a name or a site. Relay uses these to understand your space.
            </p>
            <label>
              Name
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Competitor name"
              />
            </label>
            <label>
              Website
              <input
                value={site}
                onChange={(e) => setSite(e.target.value)}
                placeholder="example.com"
              />
            </label>
            <div className="modal-actions">
              {selected >= 0 && (
                <Button
                  className="danger"
                  onClick={() => {
                    setCompetitors(
                      competitors.filter((_, i) => i !== selected),
                    );
                    close();
                    notify("Competitor removed locally");
                  }}
                >
                  Remove
                </Button>
              )}
              <Button onClick={close}>Cancel</Button>
              <Button className="dark" type="submit">
                {selected >= 0 ? "Save" : "Add competitor"}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
function Products({ notify }: { notify: (s: string) => void }) {
  const [type, setType] = useStored("sellType", "Products");
  const [products, setProducts] = useStored<
    { name: string; description: string; price: string }[]
  >("products", []);
  const [open, setOpen] = useState(false);
  return (
    <>
      <section className="surface section-space">
        <h2 className="label">What you sell</h2>
        <Pills
          items={["Products", "A service"]}
          value={type}
          onChange={setType}
        />
        <p>
          Relay puts your real product in your ads. The Main image is used
          first.
        </p>
        {type === "A service" && (
          <label>
            Describe your service
            <textarea
              rows={4}
              placeholder="What do you offer?"
              onBlur={(e) =>
                localStorage.setItem("fastlane:service", e.target.value)
              }
            />
          </label>
        )}
      </section>
      <section className="surface section-space">
        <div className="split-heading">
          <div>
            <h2 className="label">Products</h2>
            <p>{products.length} products, up to 24</p>
          </div>
          <Button onClick={() => setOpen(true)}>Add product</Button>
        </div>
        {products.length ? (
          products.map((p, i) => (
            <InfoRow
              key={p.name}
              title={p.name}
              description={`${p.description} ${p.price}`}
            >
              <Button
                onClick={() => setProducts(products.filter((_, n) => n !== i))}
              >
                Remove
              </Button>
            </InfoRow>
          ))
        ) : (
          <p>
            No products on file yet. Add one with a photo and Relay puts it in
            your ads.
          </p>
        )}
      </section>
      {open && (
        <Modal title="Add product" onClose={() => setOpen(false)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const d = new FormData(e.currentTarget);
              setProducts([
                ...products,
                {
                  name: String(d.get("name")),
                  description: String(d.get("description")),
                  price: String(d.get("price")),
                },
              ]);
              setOpen(false);
              notify("Product saved locally");
            }}
          >
            <label>
              Product name
              <input required name="name" />
            </label>
            <label>
              Description
              <textarea name="description" rows={3} />
            </label>
            <label>
              Price
              <input name="price" />
            </label>
            <UploadArea accept="image/*" label="Add product photos" />
            <Button type="submit" className="dark">
              Save product
            </Button>
          </form>
        </Modal>
      )}
    </>
  );
}
function MediaUpload({ kind }: { kind: string }) {
  const workspace = useWorkspace();
  return <MediaUploadContent key={`${kind}:${workspace.status}:${workspace.id ?? ""}:${workspace.generation}`} kind={kind} />;
}

function MediaUploadContent({ kind }: { kind: string }) {
  const api = useWorkspaceApi();
  const workspace = useWorkspace();
  const scopeKey = `${workspace.status}:${workspace.id ?? ""}:${workspace.generation}`;
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;
  const [items, setItems] = useState<{ id: string; name: string; type: string; url: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const demo = kind === "demo";
  useEffect(() => {
    scopeRef.current = scopeKey;
    setItems([]);
    setMessage("");
  }, [scopeKey]);
  useEffect(() => {
    if (workspace.status !== "ready" || !workspace.id) return;
    let active = true;
    const requestScope = scopeKey;
    void (async () => {
      try {
        const listContext = demo ? "demo_video" : "library";
        const result = await api.request<{ media: { id: string; version: number; name?: string; fileName?: string; mimeType: string }[] }>(`/api/workspaces/:workspaceId/creative/media?limit=100&context=${listContext}`, { method: "GET" });
        const visible = (result.media ?? []).map((media) => ({
          id: media.id,
          name: media.name ?? media.fileName ?? media.id,
          type: media.mimeType,
          url: `/api/workspaces/${encodeURIComponent(workspace.id!)}/creative/media/${encodeURIComponent(media.id)}/preview?version=${media.version}`,
        }));
        if (active && scopeRef.current === requestScope) setItems(visible.filter((item) => item.url));
      } catch (error) {
        if (active && scopeRef.current === requestScope && error instanceof Error) setMessage(error.message);
      }
    })();
    return () => { active = false; };
  }, [api, demo, scopeKey, workspace.id, workspace.status]);
  const upload = async (file: File) => {
    const requestScope = scopeRef.current;
    try {
      if (scopeRef.current === requestScope) setMessage(`Uploading ${file.name}…`);
      const media = await uploadCreativeMedia(api, file, demo ? "demo_video" : "library");
      if (scopeRef.current !== requestScope) return;
      const previewUrl = `/api/workspaces/${encodeURIComponent(workspace.id!)}/creative/media/${encodeURIComponent(media.id)}/preview?version=${media.version}`;
      if (scopeRef.current !== requestScope) return;
      setItems((previous) => [...previous, { id: media.id, name: file.name, type: media.mimeType, url: previewUrl }]);
      setMessage(`${file.name} uploaded and verified.`);
    } catch (error) {
      if (scopeRef.current === requestScope) setMessage(error instanceof Error ? error.message : "Upload is unavailable. Try again later.");
    }
  };
  const uploadFiles = async (files: File[]) => {
    if (busy || workspace.status === "loading") return;
    setBusy(true);
    try {
      for (const file of files) await upload(file);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <UploadArea
        label={demo ? "Upload videos" : "Choose files"}
        accept={
          demo ? "video/mp4,video/quicktime,.mov" : "image/jpeg,image/png,image/webp,video/mp4,video/quicktime,.jpg,.jpeg,.png,.webp,.mov"
        }
        onFiles={(files) => void uploadFiles(files)}
      />
      {workspace.status === "loading" && <p role="status" className="muted small">Checking the current workspace…</p>}
      {busy && <p role="status" className="muted small">Uploading and verifying privately…</p>}
      {message && <p role="status" className="muted small">{message}</p>}
      {!items.length && demo && (
        <Empty
          title="No demo videos uploaded yet"
          description="MP4 or MOV · Max 100 MiB · Max 30 seconds"
        />
      )}
      <div className="media-grid">
        {items.map((file, i) => (
          <div key={file.id} className="surface">
            {file.type.startsWith("image") ? (
              <img src={file.url} alt={file.name} />
            ) : file.type.startsWith("audio/") ? (
              <audio src={file.url} controls />
            ) : (
              <video src={file.url} controls>
                <track kind="captions" label="Captions not supplied" />
              </video>
            )}
            <p>{file.name}</p>
            <Button onClick={() => setItems((current) => current.filter((_, n) => n !== i))}>
              Hide preview
            </Button>
          </div>
        ))}
      </div>
      <p className="muted small">
        Images up to 10 MiB and videos up to 50 MiB are checked before they are added. Private preview links expire after two minutes.
      </p>
    </>
  );
}

function PronunciationAudio() {
  const api = useWorkspaceApi();
  const workspace = useWorkspace();
  const [busy, setBusy] = useState(false);
  const [audio, setAudio] = useState<{ id: string; url: string } | null>(null);
  const [message, setMessage] = useState("");
  const scope = `${workspace.status}:${workspace.id ?? ""}:${workspace.generation}`;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const upload = async (file: File) => {
    const requestedScope = scopeRef.current;
    setBusy(true);
    setMessage("Uploading and verifying pronunciation audio…");
    try {
      const media = await uploadCreativeMedia(api, file, "pronunciation_audio");
      if (scopeRef.current !== requestedScope) return;
      const previewUrl = `/api/workspaces/${encodeURIComponent(workspace.id!)}/creative/media/${encodeURIComponent(media.id)}/preview?version=${media.version}`;
      if (scopeRef.current !== requestedScope) return;
      setAudio({ id: media.id, url: previewUrl });
      setMessage("Pronunciation audio uploaded and verified.");
    } catch (error) {
      if (scopeRef.current === requestedScope) setMessage(error instanceof Error ? error.message : "Audio upload is unavailable.");
    } finally {
      if (scopeRef.current === requestedScope) setBusy(false);
    }
  };
  return (
    <div>
      <label className="button">
        {busy ? "Uploading…" : audio ? "Replace recording" : "Record or choose audio"}
        <input type="file" accept="audio/mpeg,audio/mp4,audio/wav,audio/ogg,audio/webm" hidden disabled={busy || workspace.status !== "ready"} onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void upload(file);
        }} />
      </label>
      {audio && <audio src={audio.url} controls aria-label="Verified pronunciation reference" />}
      {audio && <p className="muted small">Verified private audio reference · {audio.id}</p>}
      {message && <p role="status" className="muted small">{message}</p>}
      <p className="muted small">MP3, M4A, WAV, OGG, or WebM · Max 10 MiB · Max 60 seconds. Private playback links expire after two minutes.</p>
    </div>
  );
}
