"use client";
import { useState } from "react";
import {
  BrandProductsWorkspace,
  BrandProfileWorkspace,
} from "@/modules/brand/client/brand-workspace";
import type { BrandMediaUploadPort } from "@/modules/brand/client/media-upload-port";
import { UploadArea } from "./app";
import { brandTabs } from "./data";
import { Button, Empty, Icon, Modal, PageHeader, Tabs, useStored } from "./ui";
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
  mediaUploadPort,
}: {
  path: string;
  notify: (s: string) => void;
  mediaUploadPort?: BrandMediaUploadPort;
}) {
  return (
    <>
      <PageHeader title="Brand" />
      <Tabs items={brandTabs} current={path} />
      {path === "/brand" ? (
        <BrandProfileWorkspace
          notify={notify}
          mediaUploadPort={mediaUploadPort}
        />
      ) : path === "/brand/competitors" ? (
        <Competitors notify={notify} />
      ) : path === "/brand/products" ? (
        <BrandProductsWorkspace
          notify={notify}
          mediaUploadPort={mediaUploadPort}
        />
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
