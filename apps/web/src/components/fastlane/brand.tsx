"use client";
import { BrandMediaLibrary } from "@/modules/brand/client/brand-media-library";
import {
  BrandProductsWorkspace,
  BrandProfileWorkspace,
} from "@/modules/brand/client/brand-workspace";
import { PilotStoragePanel } from "@/modules/brand/client/pilot-storage-panel";
import {
  useWorkspace as useCreativeWorkspace,
  workspaceScopeKey,
} from "@/modules/creative/client/workspace-client";
import { CompetitorClient } from "@/modules/intelligence/presentation/client";
import { brandTabs } from "./data";
import { PageHeader, Tabs } from "./ui";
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
  const workspace = useCreativeWorkspace();
  return (
    <>
      <PageHeader title="Brand" />
      <Tabs items={brandTabs} current={path} />
      {path.startsWith("/brand/competitors") ? null : (
        <PilotStoragePanel key={workspaceScopeKey(workspace)} />
      )}
      {path === "/brand" ? (
        <BrandProfileWorkspace notify={notify} />
      ) : path === "/brand/competitors" ? (
        <Competitors notify={notify} />
      ) : path === "/brand/products" ? (
        <BrandProductsWorkspace notify={notify} />
      ) : (
        <>
          <h2 className="label">
            {path.endsWith("demo-videos") ? "Demo videos" : "Photos and videos"}
          </h2>
          <p>
            {path.endsWith("demo-videos")
              ? "A demo video is a short clip of your product in use. Guido opens it with a hook to make video hook posts."
              : "Upload photos and videos, then assign each as a logo, general asset or past ad. Media is not automatically classified."}
          </p>
          <MediaUpload
            kind={path.endsWith("demo-videos") ? "demo" : "photos"}
            notify={notify}
          />
        </>
      )}
    </>
  );
}
export function Competitors(props: {
  notify: (s: string) => void;
  onEditingChange?: (open: boolean) => void;
}) {
  return <CompetitorClient {...props} />;
}
function MediaUpload({
  kind,
  notify,
}: {
  kind: "demo" | "photos";
  notify: (message: string) => void;
}) {
  const workspace = useCreativeWorkspace();
  return (
    <BrandMediaLibrary
      key={`${kind}:${workspaceScopeKey(workspace)}`}
      kind={kind}
      notify={notify}
    />
  );
}
