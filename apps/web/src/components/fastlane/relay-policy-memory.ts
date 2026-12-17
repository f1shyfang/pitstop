import type { WorkspaceState } from "@/components/providers/workspace-provider";
import type { PolicyRecoverySnapshot } from "./relay-policy-controls";
export const policyRecoveryMs = 10 * 60 * 1000;
type Entry = {
  authority: string;
  owner: object | null;
  value: PolicyRecoverySnapshot;
  nonce: object | null;
  expiresAt: number;
  released: number | null;
  paused: boolean;
  warning: string;
  timer: ReturnType<typeof setTimeout>;
};
// The provider keeps clear stable across refresh, and replaces it for a new auth epoch.
// A new provider instance cannot inherit another instance's pending intent.
const entries = new WeakMap<WorkspaceState["clear"], Entry>();
const interrupted =
  "Policy recovery needs a current read. Reload saved preferences before a separate change. An earlier save may still take effect.";
function authority(state: WorkspaceState) {
  return state.actor && state.selectedWorkspace
    ? JSON.stringify([
        state.actor.id,
        state.selectedWorkspace.id,
        state.selectedWorkspace.role,
      ])
    : null;
}
function forget(key: WorkspaceState["clear"], entry: Entry) {
  if (entries.get(key) === entry) {
    clearTimeout(entry.timer);
    entries.delete(key);
  }
}
function expire(entry: Entry) {
  const before = entry.value;
  if (
    !before.command &&
    !Object.keys(before.drafts).length &&
    !before.readGate.policies &&
    !before.readGate.accounts
  )
    return false;
  if (!before.command && !Object.keys(before.drafts).length && entry.warning)
    return true;
  const acknowledged = before.command?.phase === "acknowledged";
  entry.value = {
    command: null,
    drafts: {},
    floors: { ...before.floors },
    readGate: { policies: true, accounts: true },
  };
  entry.paused = true;
  entry.warning = acknowledged
    ? "Earlier policy save recorded. Recovery expired. Reload saved preferences for current state."
    : before.command
      ? "Policy recovery expired. An earlier save may still take effect. Reload saved preferences before a separate change."
      : Object.keys(before.drafts).length
        ? "Staged policy limit recovery expired. Reload current preferences before editing again."
        : "A policy or account read was interrupted. Reload current preferences to continue.";
  return true;
}
export function rememberPolicy(
  state: WorkspaceState,
  owner: object,
  value: PolicyRecoverySnapshot,
  paused = false,
) {
  if (typeof state.clear !== "function") return;
  const identity = authority(state);
  if (!identity) return;
  const prior = entries.get(state.clear);
  if (prior?.owner && prior.owner !== owner) return;
  const nonce = value.command?.nonce ?? null;
  const expiresAt =
    value.command?.expiresAt ??
    (prior?.nonce === null &&
    prior.owner === owner &&
    JSON.stringify(prior.value.drafts) === JSON.stringify(value.drafts)
      ? prior.expiresAt
      : Date.now() + policyRecoveryMs);
  if (prior) clearTimeout(prior.timer);
  const key = state.clear;
  const entry: Entry = {
    authority: identity,
    owner,
    value,
    nonce,
    expiresAt,
    released: null,
    paused,
    warning:
      paused &&
      prior?.owner === owner &&
      prior.paused &&
      prior.value.readGate.policies === value.readGate.policies &&
      prior.value.readGate.accounts === value.readGate.accounts
        ? prior.warning
        : "",
    timer: setTimeout(
      () => {
        if (entries.get(key) === entry && !expire(entry)) forget(key, entry);
      },
      Math.max(0, expiresAt - Date.now()),
    ),
  };
  if (expiresAt <= Date.now() && !expire(entry)) {
    clearTimeout(entry.timer);
    entries.delete(key);
    return;
  }
  entries.set(key, entry);
}
export function releasePolicy(
  state: WorkspaceState,
  actual: WorkspaceState,
  owner: object,
) {
  if (typeof state.clear !== "function") return;
  const entry = entries.get(state.clear);
  if (!entry || entry.owner !== owner) return;
  const refreshing =
    actual.status === "loading" && !actual.actor && !actual.selectedWorkspace;
  const same =
    actual.status === "ready" && authority(actual) === entry.authority;
  if (
    actual.clear !== state.clear ||
    actual.generation <= state.generation ||
    (!refreshing && !same)
  ) {
    forget(state.clear, entry);
    return;
  }
  entry.owner = null;
  entry.released = refreshing ? actual.generation : actual.generation - 1;
}
export function restorePolicy(state: WorkspaceState, owner: object) {
  const empty = { value: null, paused: false, warning: "" };
  if (typeof state.clear !== "function") return empty;
  const entry = entries.get(state.clear);
  if (!entry) return empty;
  if (authority(state) !== entry.authority) {
    forget(state.clear, entry);
    return empty;
  }
  if (entry.owner && entry.owner !== owner) return empty;
  if (entry.expiresAt <= Date.now() && !expire(entry)) {
    forget(state.clear, entry);
    return empty;
  }
  // Overlapping refreshes can skip a generation. Retire private bytes when continuity
  // cannot be proved, while retaining the warning and observed revision floors.
  if (
    !entry.owner &&
    (entry.released === null || state.generation !== entry.released + 1)
  ) {
    entry.value = {
      command: null,
      drafts: {},
      floors: { ...entry.value.floors },
      readGate: { policies: true, accounts: true },
    };
    entry.paused = true;
    entry.warning = interrupted;
  }
  entry.owner = owner;
  entry.released = null;
  return { value: entry.value, paused: entry.paused, warning: entry.warning };
}
export function retirePolicy(
  state: WorkspaceState,
  owner: object,
  value: PolicyRecoverySnapshot,
) {
  if (typeof state.clear !== "function") return;
  const entry = entries.get(state.clear);
  if (entry && entry.owner !== owner) return;
  rememberPolicy(state, owner, { ...value, command: null }, true);
  const current = entries.get(state.clear);
  if (current?.owner === owner) current.warning = interrupted;
}
