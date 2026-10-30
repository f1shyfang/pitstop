"use client";

import { useAuth } from "@clerk/nextjs";
import Image from "next/image";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  type CreativeWorkspaceApi,
  useWorkspace,
  workspaceScopeKey,
} from "@/modules/creative/client/workspace-client";

type Source = { assetId: string; version: number };
export function parseCustomSource(
  input: Record<string, unknown>,
): Source[] | null {
  const media = input.media;
  if (!Array.isArray(media) || media.length === 0 || media.length > 1)
    return null;
  const [entry] = media;
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const { assetId, version } = entry as Record<string, unknown>;
  if (
    typeof assetId !== "string" ||
    !assetId ||
    !Number.isSafeInteger(version) ||
    (version as number) < 1
  )
    return null;
  return [{ assetId, version: version as number }];
}

export function CustomSourcePreview({
  api,
  input,
  creativeId,
  variantId,
  expectedMode,
}: {
  api: CreativeWorkspaceApi;
  input: Record<string, unknown>;
  creativeId: string;
  variantId: string;
  expectedMode?: string;
}) {
  const workspace = useWorkspace();
  const auth = useAuth();
  const sessionKey = JSON.stringify([
    workspaceScopeKey(workspace),
    auth.sessionId ?? "",
    Boolean(auth.isLoaded && auth.isSignedIn),
  ]);
  const media = input.media;
  const source = useMemo(() => parseCustomSource({ media })?.[0], [media]);
  const owner = JSON.stringify([
    sessionKey,
    creativeId,
    variantId,
    source,
    input.modeKey,
    expectedMode,
  ]);
  const currentOwner = useRef(owner);
  currentOwner.current = owner;
  const sequence = useRef(0);
  const mounted = useRef(true);
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState<{
    owner: string;
    operation: number;
    url?: string;
    error?: string;
    loading: boolean;
  }>({ owner, operation: 0, loading: true });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      sequence.current++;
    };
  }, []);
  useEffect(() => {
    const id = sequence.current + 1 + refresh;
    sequence.current = id;
    let current = true;
    const valid = () =>
      current &&
      mounted.current &&
      sequence.current === id &&
      currentOwner.current === owner &&
      api.isCurrent?.() !== false;
    setState({ owner, operation: id, loading: true });
    if (input.modeKey !== "image" && input.modeKey !== "video") {
      setState({
        owner,
        operation: id,
        loading: false,
        error: "This saved Custom draft has an unknown source type.",
      });
      return () => {
        current = false;
      };
    }
    if (expectedMode && expectedMode !== input.modeKey) {
      setState({
        owner,
        operation: id,
        loading: false,
        error:
          "This saved Custom source type does not match its creative. Start a new draft to change it.",
      });
      return () => {
        current = false;
      };
    }
    if (!source) {
      setState({
        owner,
        operation: id,
        loading: false,
        error:
          "This saved Custom draft has an unsupported or missing source reference.",
      });
      return () => {
        current = false;
      };
    }
    if (
      auth.isLoaded !== true ||
      auth.isSignedIn !== true ||
      !auth.sessionId ||
      workspace.status !== "ready"
    ) {
      setState({
        owner,
        operation: id,
        loading: false,
        error: "Sign in to the same workspace session to preview this source.",
      });
      return () => {
        current = false;
      };
    }
    if (!valid())
      return () => {
        current = false;
      };
    const controller = new AbortController();
    api
      .request<{ url: string }>(
        `/api/workspaces/:workspaceId/creative/media/${encodeURIComponent(source.assetId)}/access?version=${source.version}`,
        { signal: controller.signal },
      )
      .then(({ url }) => {
        if (valid()) setState({ owner, operation: id, loading: false, url });
      })
      .catch((error: unknown) => {
        if (valid())
          setState({
            owner,
            operation: id,
            loading: false,
            error:
              error instanceof Error
                ? error.message
                : "Source access is unavailable.",
          });
      });
    return () => {
      current = false;
      controller.abort();
    };
  }, [
    api,
    owner,
    source,
    auth.isLoaded,
    auth.isSignedIn,
    auth.sessionId,
    workspace.status,
    refresh,
    expectedMode,
    input.modeKey,
  ]);
  const visible =
    state.owner === owner &&
    state.operation === sequence.current &&
    api.isCurrent?.() !== false;
  const refreshAccess = () => {
    if (
      !mounted.current ||
      currentOwner.current !== owner ||
      api.isCurrent?.() === false
    )
      return;
    sequence.current++;
    setState({ owner, operation: sequence.current, loading: true });
    setRefresh((value) => value + 1);
  };
  if (!visible || state.loading)
    return (
      <div className="reference-image" role="status">
        Loading authorized source preview…
      </div>
    );
  if (!state.url || state.error)
    return (
      <div className="inline-notice" role="alert">
        <span>{state.error ?? "Source is unavailable."}</span>
        <button type="button" onClick={refreshAccess}>
          Retry preview
        </button>
        <a className="button" href="/studio/create/custom">
          Start new draft
        </a>
      </div>
    );
  const mode = input.modeKey;
  const renderedOperation = state.operation;
  const active = (old: typeof state) =>
    mounted.current &&
    renderedOperation === sequence.current &&
    old.operation === renderedOperation &&
    currentOwner.current === owner &&
    api.isCurrent?.() !== false &&
    old.owner === owner;
  return (
    <div>
      {mode === "image" ? (
        <Image
          src={state.url}
          alt="Saved Custom source"
          width={900}
          height={900}
          unoptimized
          onError={() =>
            setState((old) =>
              active(old)
                ? {
                    owner,
                    operation: old.operation,
                    loading: false,
                    error: "The authorized image could not be decoded.",
                  }
                : old,
            )
          }
        />
      ) : (
        // biome-ignore lint/a11y/useMediaCaption: Saved source media has no transcript or caption resource.
        <video
          controls
          src={state.url}
          onError={() =>
            setState((old) =>
              active(old)
                ? {
                    owner,
                    operation: old.operation,
                    loading: false,
                    error: "The authorized video could not be decoded.",
                  }
                : old,
            )
          }
        />
      )}
      <button type="button" onClick={refreshAccess}>
        Refresh source access
      </button>
    </div>
  );
}
