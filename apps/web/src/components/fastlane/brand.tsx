"use client";
import { useEffect, useRef, useState } from "react";
import {
  BrandProductsWorkspace,
  BrandProfileWorkspace,
} from "@/modules/brand/client/brand-workspace";
import type { BrandMediaUploadPort } from "@/modules/brand/client/media-upload-port";
import {
  uploadCreativeMedia,
  useWorkspace,
  useWorkspaceApi,
} from "@/modules/creative/client/workspace-client";
import { CompetitorClient } from "@/modules/intelligence/presentation/client";
import { UploadArea } from "./app";
import { brandTabs } from "./data";
import { Button, Empty, PageHeader, Tabs } from "./ui";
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
  return <CompetitorClient notify={notify} />;
}
function MediaUpload({ kind }: { kind: string }) {
  const workspace = useWorkspace();
  return (
    <MediaUploadContent
      key={`${kind}:${workspace.status}:${workspace.id ?? ""}:${workspace.generation}`}
      kind={kind}
    />
  );
}

function MediaUploadContent({ kind }: { kind: string }) {
  const api = useWorkspaceApi();
  const workspace = useWorkspace();
  const scopeKey = `${workspace.status}:${workspace.id ?? ""}:${workspace.generation}`;
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;
  const [items, setItems] = useState<
    { id: string; name: string; type: string; url: string }[]
  >([]);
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
        const result = await api.request<{
          media: {
            id: string;
            name?: string;
            fileName?: string;
            mimeType: string;
          }[];
        }>(
          `/api/workspaces/:workspaceId/creative/media?limit=100&context=${listContext}`,
          { method: "GET" },
        );
        const visible = await Promise.all(
          (result.media ?? []).map(async (media) => {
            const access = await api.request<{
              url?: string;
              accessUrl?: string;
            }>(
              `/api/workspaces/:workspaceId/creative/media/${encodeURIComponent(media.id)}/access`,
              { method: "GET" },
            );
            return {
              id: media.id,
              name: media.name ?? media.fileName ?? media.id,
              type: media.mimeType,
              url: access.url ?? access.accessUrl ?? "",
            };
          }),
        );
        if (active && scopeRef.current === requestScope)
          setItems(visible.filter((item) => item.url));
      } catch (error) {
        if (
          active &&
          scopeRef.current === requestScope &&
          error instanceof Error
        )
          setMessage(error.message);
      }
    })();
    return () => {
      active = false;
    };
  }, [api, demo, scopeKey, workspace.id, workspace.status]);
  const upload = async (file: File) => {
    const requestScope = scopeRef.current;
    try {
      if (scopeRef.current === requestScope)
        setMessage(`Uploading ${file.name}…`);
      const media = await uploadCreativeMedia(
        api,
        file,
        demo ? "demo_video" : "library",
      );
      if (scopeRef.current !== requestScope) return;
      const access = await api.request<{ url?: string; accessUrl?: string }>(
        `/api/workspaces/:workspaceId/creative/media/${encodeURIComponent(media.id)}/access`,
        { method: "GET" },
      );
      if (scopeRef.current !== requestScope) return;
      const previewUrl = access.url ?? access.accessUrl;
      if (!previewUrl)
        throw new Error(
          "Media was verified, but preview access is unavailable.",
        );
      setItems((previous) => [
        ...previous,
        {
          id: media.id,
          name: file.name,
          type: media.mimeType,
          url: previewUrl,
        },
      ]);
      setMessage(`${file.name} uploaded and verified.`);
    } catch (error) {
      if (scopeRef.current === requestScope)
        setMessage(
          error instanceof Error
            ? error.message
            : "Upload is unavailable. Try again later.",
        );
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
          demo
            ? "video/mp4,video/quicktime,.mov"
            : "image/jpeg,image/png,image/webp,video/mp4,video/quicktime,.jpg,.jpeg,.png,.webp,.mov"
        }
        onFiles={(files) => void uploadFiles(files)}
      />
      {workspace.status === "loading" && (
        <p role="status" className="muted small">
          Checking the current workspace…
        </p>
      )}
      {busy && (
        <p role="status" className="muted small">
          Uploading and verifying privately…
        </p>
      )}
      {message && (
        <p role="status" className="muted small">
          {message}
        </p>
      )}
      {!items.length && demo && (
        <Empty
          title="No demo videos uploaded yet"
          description="MP4 or MOV · Max 50 MiB · Max 10 minutes"
        />
      )}
      <div className="media-grid">
        {items.map((file, i) => (
          <div key={file.id} className="surface">
            {file.type.startsWith("image") ? (
              <img src={file.url} alt={file.name} />
            ) : (
              <video src={file.url} controls>
                <track kind="captions" label="Captions not supplied" />
              </video>
            )}
            <p>{file.name}</p>
            <Button
              onClick={() =>
                setItems((current) => current.filter((_, n) => n !== i))
              }
            >
              Hide preview
            </Button>
          </div>
        ))}
      </div>
      <p className="muted small">
        Images up to 10 MiB and videos up to 50 MiB are checked before they are
        added. Private preview links expire after two minutes.
      </p>
    </>
  );
}
