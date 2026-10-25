"use client";

import { useRef } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import { BrandProductsClient, BrandProfileClient } from "./brand-client";
import { createBrandMediaUploadPort } from "./creative-media-upload";
import type { BrandMediaUploadPort } from "./media-upload-port";

function useBrandMediaUploadPort(): BrandMediaUploadPort {
  const identity = useWorkspace();
  const { request } = useWorkspaceApi();
  const currentBindingsRef = useRef({ identity, request });
  currentBindingsRef.current = { identity, request };
  const portRef = useRef<BrandMediaUploadPort | null>(null);
  if (!portRef.current) {
    portRef.current = createBrandMediaUploadPort({
      request: (path: string, init?: RequestInit) =>
        currentBindingsRef.current.request(path, init),
      currentWorkspace: () => {
        const current = currentBindingsRef.current.identity.current();
        return {
          status: current.status,
          selectedWorkspace: current.selectedWorkspace,
          generation: current.generation,
        };
      },
    });
  }
  return portRef.current;
}

export function BrandProfileWorkspace({
  notify,
}: {
  notify: (message: string) => void;
}) {
  const { status, selectedWorkspace, generation } = useWorkspace();
  const { request } = useWorkspaceApi();
  const mediaUploadPort = useBrandMediaUploadPort();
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
}: {
  notify: (message: string) => void;
}) {
  const { status, selectedWorkspace, generation } = useWorkspace();
  const { request } = useWorkspaceApi();
  const mediaUploadPort = useBrandMediaUploadPort();
  return (
    <BrandProductsClient
      workspace={{ status, id: selectedWorkspace?.id ?? null, generation }}
      request={request}
      notify={notify}
      mediaUploadPort={mediaUploadPort}
    />
  );
}
