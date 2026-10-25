"use client";

import { useWorkspace } from "@/components/providers/workspace-provider";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import { BrandProductsClient, BrandProfileClient } from "./brand-client";
import type { BrandMediaUploadPort } from "./media-upload-port";

export function BrandProfileWorkspace({
  notify,
  mediaUploadPort,
}: {
  notify: (message: string) => void;
  mediaUploadPort?: BrandMediaUploadPort;
}) {
  const { status, selectedWorkspace, generation } = useWorkspace();
  const { request } = useWorkspaceApi();
  return (
    <BrandProfileClient
      workspace={{ status, id: selectedWorkspace?.id ?? null, generation }}
      request={request}
      notify={notify}
      mediaUploadPort={mediaUploadPort}
    />
  );
}

export function BrandProductsWorkspace({
  notify,
  mediaUploadPort,
}: {
  notify: (message: string) => void;
  mediaUploadPort?: BrandMediaUploadPort;
}) {
  const { status, selectedWorkspace, generation } = useWorkspace();
  const { request } = useWorkspaceApi();
  return (
    <BrandProductsClient
      workspace={{ status, id: selectedWorkspace?.id ?? null, generation }}
      request={request}
      notify={notify}
      mediaUploadPort={mediaUploadPort}
    />
  );
}
