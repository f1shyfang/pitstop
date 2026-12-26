"use client";

import { useAuth } from "@clerk/nextjs";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/fastlane/ui";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import { LANGUAGES } from "../domain/prefs";

const snapshotSchema = z.object({
  membershipId: z.string().uuid().optional(),
  workspace: z.object({
    language: z.enum(LANGUAGES),
    notificationEmailEnabled: z.boolean(),
    failedPosts: z.boolean(),
    disclosureReview: z.boolean(),
    version: z.number().int().positive(),
  }),
  member: z.object({
    readyToReview: z.boolean(),
    dailyDigest: z.boolean(),
    urgentDecisions: z.boolean(),
    unfinishedWork: z.boolean(),
    usageCap: z.boolean(),
    socialAccounts: z.boolean(),
    version: z.number().int().positive(),
  }),
});
type Snapshot = z.infer<typeof snapshotSchema>;
type Change =
  | { kind: "language"; value: string; label: string }
  | {
      kind: "workspace";
      key: "notificationEmailEnabled" | "failedPosts" | "disclosureReview";
      value: boolean;
      label: string;
    }
  | {
      kind: "member";
      key: keyof Omit<Snapshot["member"], "version">;
      value: boolean;
      label: string;
    };
const path = "/api/identity/workspaces/:workspaceId/preferences";
function scopeOf(
  identity: ReturnType<typeof useWorkspace>,
  auth: ReturnType<typeof useAuth>,
) {
  return JSON.stringify([
    identity.status,
    identity.actor?.id,
    identity.selectedWorkspace?.id,
    identity.selectedWorkspace?.role,
    identity.generation,
    auth.isLoaded,
    auth.isSignedIn,
    auth.sessionId,
  ]);
}
function frameFor(scope: string, ready: boolean) {
  return {
    scope,
    ready,
    data: null as Snapshot | null,
    blocked: true,
    needsWorkspaceRefresh: false,
    reading: false,
    writing: false,
    serial: 0,
    controller: null as AbortController | null,
  };
}
type Frame = ReturnType<typeof frameFor>;
function checkMembershipVersion(frame: Frame, snapshot: Snapshot) {
  if (
    frame.data &&
    (snapshot.member.version < frame.data.member.version ||
      (frame.data.membershipId !== undefined &&
        snapshot.membershipId !== frame.data.membershipId))
  ) {
    // Removing a member also removes their personal preference row. A new
    // membership may start again at version one, under a fresh workspace read.
    frame.needsWorkspaceRefresh = true;
    throw Error(
      "Your personal settings may have been reset. Refresh the workspace to check your current access and saved preferences.",
    );
  }
}

type View = {
  frame: Frame;
  data: Snapshot | null;
  loading: boolean;
  saving: boolean;
  error: string;
  intent: string;
  reconciled: boolean;
};
const message = (cause: unknown) =>
  cause instanceof Error && cause.name !== "AbortError"
    ? cause.message
    : "Preference access changed. Reload the current preferences before trying again.";

/** One current actor/workspace/role/session owns both saved versions and work. */
export function useIdentityPreferenceState() {
  const identity = useWorkspace(),
    auth = useAuth();
  const { request } = useWorkspaceApi();
  const scope = scopeOf(identity, auth);
  const ready =
    identity.status === "ready" &&
    Boolean(
      identity.actor?.id &&
        identity.selectedWorkspace?.id &&
        auth.isLoaded &&
        auth.isSignedIn &&
        auth.sessionId,
    );
  const frameRef = useRef(frameFor(scope, ready));
  if (frameRef.current.scope !== scope)
    frameRef.current = frameFor(scope, ready);
  const frame = frameRef.current;
  const latest = useRef({ identity, auth, request });
  latest.current = { identity, auth, request };
  const alive = useRef(true);
  const [view, setView] = useState<View>({
    frame,
    data: null,
    loading: ready,
    saving: false,
    error: "",
    intent: "",
    reconciled: false,
  });
  const valid = useCallback((candidate: Frame) => {
    const context = latest.current;
    return (
      alive.current &&
      candidate.ready &&
      frameRef.current === candidate &&
      scopeOf(context.identity.current(), context.auth) === candidate.scope
    );
  }, []);
  const load = useCallback(
    async (candidate: Frame) => {
      if (!valid(candidate) || candidate.writing || candidate.reading) return;
      candidate.reading = true;
      candidate.blocked = true;
      const serial = ++candidate.serial,
        controller = new AbortController();
      candidate.controller = controller;
      setView((previous) => ({
        frame: candidate,
        data: candidate.data,
        loading: true,
        saving: false,
        error: "",
        intent: previous.frame === candidate ? previous.intent : "",
        reconciled: false,
      }));
      try {
        const response = await latest.current.request<unknown>(path, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!valid(candidate) || serial !== candidate.serial) return;
        const result = snapshotSchema.safeParse(response);
        if (!result.success)
          throw Error(
            "Saved preferences returned an unsupported format. Retry loading them.",
          );
        checkMembershipVersion(candidate, result.data);
        if (
          candidate.data &&
          result.data.workspace.version < candidate.data.workspace.version
        )
          throw Error(
            "Saved preferences returned an older version. Reload current preferences.",
          );
        candidate.data = result.data;
        candidate.blocked = false;
        setView((previous) => ({
          frame: candidate,
          data: result.data,
          loading: false,
          saving: false,
          error: "",
          intent: previous.frame === candidate ? previous.intent : "",
          reconciled: previous.frame === candidate && Boolean(previous.intent),
        }));
      } catch (cause) {
        if (valid(candidate) && serial === candidate.serial)
          setView((previous) => ({
            frame: candidate,
            data: candidate.data,
            loading: false,
            saving: false,
            error: message(cause),
            intent: previous.frame === candidate ? previous.intent : "",
            reconciled: false,
          }));
      } finally {
        if (serial === candidate.serial) candidate.reading = false;
        if (candidate.controller === controller) candidate.controller = null;
      }
    },
    [valid],
  );
  useEffect(() => {
    alive.current = true;
    void load(frame);
    return () => {
      alive.current = false;
      frame.serial++;
      frame.controller?.abort();
      frame.controller = null;
      frame.reading = false;
      frame.writing = false;
    };
  }, [frame, load]);
  const mutate = async (change: Change) => {
    const candidate = frame;
    if (
      !valid(candidate) ||
      !candidate.data ||
      candidate.blocked ||
      candidate.writing ||
      candidate.reading
    )
      return;
    const current = latest.current.identity.current();
    if (
      change.kind === "workspace" &&
      current.selectedWorkspace?.role !== "owner"
    )
      return;
    if (
      change.kind === "language" &&
      !LANGUAGES.includes(change.value as (typeof LANGUAGES)[number])
    )
      return;
    const saved = candidate.data;
    const body =
      change.kind === "language"
        ? { workspaceVersion: saved.workspace.version, language: change.value }
        : change.kind === "workspace"
          ? {
              workspaceVersion: saved.workspace.version,
              [change.key]: change.value,
            }
          : {
              memberVersion: saved.member.version,
              personal: { [change.key]: change.value },
            };
    const intent = `${change.label}: ${String(change.value)}`;
    candidate.writing = true;
    const serial = ++candidate.serial,
      controller = new AbortController();
    candidate.controller = controller;
    setView({
      frame: candidate,
      data: saved,
      loading: false,
      saving: true,
      error: "",
      intent,
      reconciled: false,
    });
    try {
      const response = await latest.current.request<unknown>(path, {
        method: "PATCH",
        signal: controller.signal,
        body: JSON.stringify({ ...body, membershipId: saved.membershipId }),
      });
      if (!valid(candidate) || serial !== candidate.serial) return;
      const result = snapshotSchema.safeParse(response);
      if (!result.success)
        throw Error(
          "The saved preference response was incomplete. Reload current preferences to reconcile.",
        );
      checkMembershipVersion(candidate, result.data);
      if (result.data.workspace.version < saved.workspace.version)
        throw Error(
          "The saved preference response was older than the current version. Reload to reconcile.",
        );
      candidate.data = result.data;
      setView({
        frame: candidate,
        data: result.data,
        loading: false,
        saving: false,
        error: "",
        intent: "",
        reconciled: false,
      });
    } catch (cause) {
      if (valid(candidate) && serial === candidate.serial) {
        candidate.blocked = true;
        setView({
          frame: candidate,
          data: saved,
          loading: false,
          saving: false,
          error: message(cause),
          intent,
          reconciled: false,
        });
      }
    } finally {
      if (serial === candidate.serial) candidate.writing = false;
      if (candidate.controller === controller) candidate.controller = null;
    }
  };
  const owned = view.frame === frame && valid(frame);
  return {
    ready,
    hasWorkspace: Boolean(identity.selectedWorkspace?.id),
    owner: identity.selectedWorkspace?.role === "owner",
    data: owned ? view.data : null,
    loading: owned ? view.loading : ready,
    saving: owned && view.saving,
    error: owned ? view.error : "",
    intent: owned ? view.intent : "",
    reconciled: owned && view.reconciled,
    disabled: !owned || frame.blocked || frame.reading || frame.writing,
    needsWorkspaceRefresh: owned && frame.needsWorkspaceRefresh,
    reload: () => {
      if (!valid(frame) || frame.writing || frame.reading) return;
      if (frame.needsWorkspaceRefresh) {
        void latest.current.identity.refresh();
        return;
      }
      void load(frame);
    },
    mutate,
  };
}

export function PreferenceRecovery({
  state,
}: {
  state: ReturnType<typeof useIdentityPreferenceState>;
}) {
  return (
    <>
      {state.loading && <p role="status">Loading saved preferences…</p>}
      {state.saving && <p role="status">Saving preference…</p>}
      {state.error && (
        <div role="alert">
          <p>{state.error}</p>
          {state.data && !state.needsWorkspaceRefresh && (
            <p>
              The change is not confirmed. Reload current preferences before
              another change.
            </p>
          )}
          <Button
            disabled={state.loading || state.saving}
            onClick={state.reload}
          >
            {state.needsWorkspaceRefresh
              ? "Refresh workspace"
              : state.data
                ? "Reload current preferences"
                : "Retry loading preferences"}
          </Button>
        </div>
      )}
      {state.intent && !state.saving && (
        <p>
          {state.reconciled ? "Previous choice" : "Unconfirmed choice"}:{" "}
          {state.intent}
        </p>
      )}
      {state.reconciled && (
        <p>
          Current saved preferences loaded. Review these values and choose again
          only if you want another change.
        </p>
      )}
    </>
  );
}
