import type { WorkspaceState } from "@/components/providers/workspace-provider";

export const platformRequestRecoveryMs = 15 * 60 * 1000;
export type PlatformRequestCommand = {
  body: string;
  key: string;
  expiresAt: number;
};
type Entry = {
  authority: string;
  command: PlatformRequestCommand | null;
  key: string;
  owner: object | null;
  releasedGeneration: number | null;
  expired: boolean;
  timer: ReturnType<typeof setTimeout>;
};
// The provider callback is stable only within one mounted provider and auth epoch.
// No component, current() callback, credential or notification callback is retained.
const memory = new WeakMap<WorkspaceState["clear"], Entry>();
const warnings = {
  expired:
    "Recovery for an earlier platform request expired. Its outcome remains unknown. Check recent requests before saving a new request.",
  interrupted:
    "An earlier platform request could not be restored safely after access refreshed. Its outcome remains unknown. Check recent requests before saving a new request.",
  stopped:
    "The previous save remains unconfirmed. Check recent requests before deliberately saving a new request. A new save could create a duplicate.",
};
type NoticeReason = keyof typeof warnings;
// Keep only the reason and authority through repeated automatic refreshes.
// Opening the form never restores the retired command body or its key.
const notices = new WeakMap<
  WorkspaceState["clear"],
  { authority: string; reason: NoticeReason }
>();
export function platformRequestAuthority(state: WorkspaceState) {
  return state.actor && state.selectedWorkspace
    ? JSON.stringify([
        state.actor.id,
        state.selectedWorkspace.id,
        state.selectedWorkspace.role,
      ])
    : null;
}
function forget(key: WorkspaceState["clear"], entry: Entry) {
  if (memory.get(key) !== entry) return;
  clearTimeout(entry.timer);
  memory.delete(key);
}
export function retainPlatformRequest(
  state: WorkspaceState,
  owner: object,
  command: PlatformRequestCommand,
) {
  if (typeof state.clear !== "function") return;
  const prior = memory.get(state.clear);
  if (prior?.owner && prior.owner !== owner) return;
  if (prior) forget(state.clear, prior);
  const authority = platformRequestAuthority(state);
  if (!authority) return;
  notices.delete(state.clear);
  const key = state.clear;
  const entry: Entry = {
    authority,
    command,
    key: command.key,
    owner,
    releasedGeneration: null,
    expired: false,
    timer: setTimeout(
      () => {
        if (memory.get(key) !== entry) return;
        entry.command = null;
        entry.expired = true;
        entry.owner = null;
      },
      Math.max(0, command.expiresAt - Date.now()),
    ),
  };
  memory.set(key, entry);
}
function markUncertain(
  state: WorkspaceState,
  entry: Entry,
  reason: NoticeReason,
) {
  forget(state.clear, entry);
  notices.set(state.clear, { authority: entry.authority, reason });
  return { command: null, warning: warnings[reason] };
}
export function clearPlatformRequest(
  state: WorkspaceState,
  owner: object,
  commandKey: string,
  reason?: NoticeReason,
) {
  const message = reason ? warnings[reason] : "";
  if (typeof state.clear !== "function") return message;
  const entry = memory.get(state.clear);
  if (
    entry &&
    (entry.owner === owner || entry.expired) &&
    entry.key === commandKey
  ) {
    if (reason) markUncertain(state, entry, reason);
    else forget(state.clear, entry);
  }
  return message;
}
export function releasePlatformRequest(
  state: WorkspaceState,
  actual: WorkspaceState,
  owner: object,
) {
  if (typeof state.clear !== "function") return;
  const entry = memory.get(state.clear);
  if (!entry || entry.owner !== owner) return;
  const refreshing =
    actual.status === "loading" && !actual.actor && !actual.selectedWorkspace;
  const same =
    actual.status === "ready" &&
    platformRequestAuthority(actual) === entry.authority;
  if (
    actual.clear !== state.clear ||
    actual.generation <= state.generation ||
    (!refreshing && !same)
  ) {
    forget(state.clear, entry);
    return;
  }
  entry.owner = null;
  entry.releasedGeneration = refreshing
    ? actual.generation
    : actual.generation - 1;
}
export function restorePlatformRequest(
  state: WorkspaceState,
  owner: object,
): { command: PlatformRequestCommand | null; warning: string } {
  const empty = { command: null, warning: "" };
  if (typeof state.clear !== "function") return empty;
  const entry = memory.get(state.clear);
  if (!entry) {
    const notice = notices.get(state.clear);
    if (!notice) return empty;
    if (notice.authority === platformRequestAuthority(state))
      return { command: null, warning: warnings[notice.reason] };
    notices.delete(state.clear);
    return empty;
  }
  if (entry.owner) return empty;
  if (platformRequestAuthority(state) !== entry.authority) {
    forget(state.clear, entry);
    return empty;
  }
  if (
    entry.expired ||
    !entry.command ||
    entry.command.expiresAt <= Date.now()
  ) {
    return markUncertain(state, entry, "expired");
  }
  if (
    state.status !== "ready" ||
    entry.releasedGeneration === null ||
    state.generation !== entry.releasedGeneration + 1
  ) {
    return markUncertain(state, entry, "interrupted");
  }
  entry.owner = owner;
  entry.releasedGeneration = null;
  return { command: entry.command, warning: "" };
}
