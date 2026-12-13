"use client";

import { useAuth } from "@clerk/nextjs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/fastlane/ui";
import type { CustomSourceAttachmentProjection } from "../application/custom-source-attachment";
import {
  type CreativeWorkspaceApi,
  useWorkspace,
  workspaceScopeKey,
} from "../client/workspace-client";
import { parseCustomSource } from "./custom-source-preview";

type Props = {
  api: CreativeWorkspaceApi;
  creativeId: string;
  variantId: string;
  expectedCreativeVersion: number;
  expectedVariantVersion: number;
  input: Record<string, unknown>;
  onAttachedChange: (attached: boolean) => void;
  onSaved?: () => void;
};
function errorStatus(error: unknown): number {
  return error &&
    typeof error === "object" &&
    "status" in error &&
    typeof error.status === "number"
    ? error.status
    : 0;
}
type ReadState = {
  phase: "loading" | "absent" | "attached" | "error";
  proof?: CustomSourceAttachmentProjection;
  error?: string;
};

/** Local attachment proof is separate from generated output and distribution. */
export function CustomAttachment(props: Props) {
  const workspace = useWorkspace();
  const auth = useAuth();
  const source = parseCustomSource(props.input)?.[0];
  const ready =
    workspace.status === "ready" &&
    Boolean(workspace.id) &&
    auth.isLoaded === true &&
    auth.isSignedIn === true &&
    Boolean(auth.sessionId) &&
    props.api.isCurrent?.() !== false;
  const owner = JSON.stringify([
    workspaceScopeKey(workspace),
    auth.sessionId,
    ready,
    props.creativeId,
    props.variantId,
    props.expectedCreativeVersion,
    props.expectedVariantVersion,
    source,
    props.input.modeKey,
  ]);
  if (!ready) return null;
  return <Attachment key={owner} {...props} workspaceId={workspace.id ?? ""} />;
}
function Attachment({
  api,
  creativeId,
  variantId,
  expectedCreativeVersion,
  expectedVariantVersion,
  input,
  onAttachedChange,
  onSaved,
  workspaceId,
}: Props & { workspaceId: string }) {
  const source = useMemo(() => parseCustomSource(input)?.[0], [input]);
  const mode = input.modeKey;
  const path = `/api/creative/creatives/${encodeURIComponent(creativeId)}/variants/${encodeURIComponent(variantId)}/custom-attachment?${new URLSearchParams({ workspaceId })}`;
  const [state, setState] = useState<ReadState>({ phase: "loading" });
  const [rights, setRights] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [conflict, setConflict] = useState(false);
  const alive = useRef(true);
  const busyRef = useRef(false);
  const requestRef = useRef(api);
  requestRef.current = api;
  const saved = useRef(onSaved);
  saved.current = onSaved;
  const readSequence = useRef(0);
  const changed = useRef(onAttachedChange);
  changed.current = onAttachedChange;
  const valid = useCallback(
    () => alive.current && requestRef.current.isCurrent?.() !== false,
    [],
  );
  const matches = useCallback(
    (proof: CustomSourceAttachmentProjection | undefined) =>
      Boolean(
        proof &&
          proof.protocol === "creative_custom_attachment_v1" &&
          proof.creativeId === creativeId &&
          proof.variantId === variantId &&
          proof.distributionEligible === false &&
          proof.source?.assetId === source?.assetId &&
          proof.source?.version === source?.version &&
          proof.source?.kind === mode,
      ),
    [creativeId, variantId, source, mode],
  );
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    let current = true;
    const controller = new AbortController();
    const operation = ++readSequence.current + refresh;
    readSequence.current = operation;
    const active = () =>
      current && valid() && readSequence.current === operation;
    changed.current(false);
    setState({ phase: "loading" });
    setRights(false);
    if (!source || (mode !== "image" && mode !== "video")) {
      setState({
        phase: "error",
        error: "Save one supported Custom source before attaching it.",
      });
      return () => {
        current = false;
      };
    }
    requestRef.current
      .request<{ customAttachment: CustomSourceAttachmentProjection }>(path, {
        signal: controller.signal,
      })
      .then((result) => {
        if (!active()) return;
        if (!matches(result.customAttachment))
          throw Error(
            "The saved attachment does not match this Custom source.",
          );
        setState({ phase: "attached", proof: result.customAttachment });
        changed.current(true);
      })
      .catch((cause) => {
        if (!active()) return;
        if (errorStatus(cause) === 404) setState({ phase: "absent" });
        else
          setState({
            phase: "error",
            error:
              cause instanceof Error
                ? cause.message
                : "Attachment access is unavailable.",
          });
      });
    return () => {
      current = false;
      controller.abort();
    };
  }, [path, refresh, source, mode, valid, matches]);
  async function attach() {
    if (
      !valid() ||
      busyRef.current ||
      state.phase !== "absent" ||
      conflict ||
      (!pending && !rights)
    )
      return;
    const body =
      pending ??
      JSON.stringify({
        requestKey: crypto.randomUUID(),
        expectedCreativeVersion,
        expectedVariantVersion,
        rightsAcknowledged: true,
      });
    setPending(body);
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await requestRef.current.request<{
        customAttachment: CustomSourceAttachmentProjection;
      }>(path, { method: "POST", body });
      if (!valid()) return;
      if (!matches(result.customAttachment))
        throw Error("The saved attachment does not match this Custom source.");
      setPending(null);
      setState({ phase: "attached", proof: result.customAttachment });
      changed.current(true);
      saved.current?.();
    } catch (cause) {
      if (!valid()) return;
      setError(
        cause instanceof Error
          ? cause.message
          : "The attachment could not be saved.",
      );
      if (errorStatus(cause) >= 400 && errorStatus(cause) < 500) {
        setPending(null);
        setRights(false);
        setConflict(true);
      }
    } finally {
      if (valid()) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }
  return (
    <section className="form-panel" aria-label="Custom source attachment">
      <h3>Attach this Custom source</h3>
      <p>
        Attach the saved source directly without AI generation. This does not
        publish media.
      </p>
      {state.phase === "loading" && (
        <p role="status">Checking saved attachment…</p>
      )}
      {state.phase === "error" && (
        <div role="alert">
          <p>{state.error}</p>
          <Button onClick={() => setRefresh((value) => value + 1)}>
            Retry attachment read
          </Button>
        </div>
      )}
      {state.phase === "attached" && (
        <>
          <p role="status">Source attached locally</p>
          <p className="muted">
            This attached source is not eligible for publishing.
          </p>
          <p>
            {state.proof?.source.mime} · {state.proof?.source.width} ×{" "}
            {state.proof?.source.height} ·{" "}
            {state.proof?.source.bytes.toLocaleString()} bytes
          </p>
          <Button onClick={() => setRefresh((value) => value + 1)}>
            Refresh attachment proof
          </Button>
        </>
      )}
      {state.phase === "absent" && (
        <>
          <label>
            <input
              type="checkbox"
              checked={rights}
              disabled={busy || !!pending || conflict}
              onChange={(event) => setRights(event.target.checked)}
            />
            I have the rights to use and attach this source.
          </label>
          <Button
            disabled={busy || conflict || (!pending && !rights)}
            onClick={() => void attach()}
          >
            {busy
              ? "Attaching…"
              : pending
                ? "Retry exact attachment"
                : "Attach source without AI"}
          </Button>
          {pending && !busy && (
            <p>
              The response was uncertain. Retry the same attachment command
              before starting another change.
            </p>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {conflict && (
        <p>
          Reload the saved creative before attaching again. Its current versions
          or access may have changed.
        </p>
      )}
    </section>
  );
}
