"use client";
import { useState } from "react";
import { InfoRow, UploadArea } from "./app";
import { brandFields, brandTabs } from "./data";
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
              ? "A demo video is a short clip of your product in use. Senna opens it with a hook to make video hook posts."
              : "Your logo, product photos, past ads and footage. Senna sorts each file. Change any it got wrong."}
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
        Senna reads these before making anything. Change one here, or ask Senna
        in a thread.
      </p>
      {brandFields.map((group) => (
        <section className="brand-group" key={group.title}>
          <h2 className="label">{group.title}</h2>
          <div className="surface field-list">
            {group.title === "Proof" && (
              <p className="field-note">
                Real words and numbers Senna may print. It never invents a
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
            Every caption, script and remix Senna writes follows these.
          </p>
          <Rules type="Do" />
          <Rules type="Don't" />
        </div>
      </section>
      <section className="surface section-space">
        <h2>Current promotion</h2>
        <p>
          Senna uses your exact words when an original ad has a promotion. You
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
        <h2>How Senna says your names</h2>
        <p>
          Videos with a voice say each name this way. Check it, write it
          yourself, or record it.
        </p>
        <InfoRow
          title="harbourhack"
          description={`Senna suggests saying it like ${pronunciation} (HAR rhymes with car and far, never with hair). Right?`}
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
          <label className="button">
            Record
            <input
              type="file"
              accept="audio/*"
              hidden
              onChange={() => notify("Audio reference selected locally")}
            />
          </label>
        </InfoRow>
      </section>
      <section className="surface section-space">
        <h2>Website</h2>
        <InfoRow
          title={values.Website || "https://harbourhack.com"}
          description="The site Senna reads to learn what you sell."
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
              notify("Refreshing the profile requires the Fastlane service")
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
              Add a name or a site. Senna uses these to understand your space.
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
          Senna puts your real product in your ads. The Main image is used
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
            No products on file yet. Add one with a photo and Senna puts it in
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
  const [items, setItems] = useStored<
    { name: string; type: string; url: string }[]
  >(`media:${kind}`, []);
  return (
    <>
      <UploadArea
        label={kind === "demo" ? "Upload videos" : "Choose files"}
        accept={
          kind === "demo" ? "video/mp4,video/quicktime" : "image/*,video/*"
        }
        onFiles={(files) => {
          for (const file of files) {
            if (file.size > 10 * 1024 * 1024) continue;
            const reader = new FileReader();
            reader.onload = () =>
              setItems((prev) => [
                ...prev,
                {
                  name: file.name,
                  type: file.type,
                  url: String(reader.result),
                },
              ]);
            reader.readAsDataURL(file);
          }
        }}
      />
      {!items.length && kind === "demo" && (
        <Empty
          title="No demo videos uploaded yet"
          description="MP4 or MOV · Max 100MB · Max 30s"
        />
      )}
      <div className="media-grid">
        {items.map((file, i) => (
          <div key={file.url} className="surface">
            {file.type.startsWith("image") ? (
              <img src={file.url} alt={file.name} />
            ) : (
              <video src={file.url} controls>
                <track kind="captions" label="Captions not supplied" />
              </video>
            )}
            <p>{file.name}</p>
            <Button onClick={() => setItems(items.filter((_, n) => n !== i))}>
              Remove
            </Button>
          </div>
        ))}
      </div>
      <p className="muted small">
        Files in this replica stay in your browser. Local previews support files
        up to 10 MB.
      </p>
    </>
  );
}
