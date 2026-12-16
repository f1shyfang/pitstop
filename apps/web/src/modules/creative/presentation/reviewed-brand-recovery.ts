"use client";

import { useAuth } from "@clerk/nextjs";
import { useWorkspace } from "@/components/providers/workspace-provider";

export type BrandBuilderRecovery = {
  title: string;
  prompt: string;
  ratio: string;
  duration: string;
  captionStyle: string;
  mentionBrand: string;
  creative: {
    id: string;
    title: string;
    formatKey: string;
    modeKey: string;
    version: number;
  };
  variant: {
    id: string;
    creativeId: string;
    inputHash: string;
    supportedOptionKey?: string;
  };
};
export type BrandRecoveryScope = {
  key: string;
  journey: string;
  authorized(): boolean;
};
export type BrandRecoveryCommand = { key: string; body: string };
export type BrandRecoveryEntry = {
  scope: BrandRecoveryScope;
  model: string;
  kind: "quote" | "job";
  command: BrandRecoveryCommand;
  builder: BrandBuilderRecovery;
  quote: unknown;
  expiresAt: number;
  busy: boolean;
};
// Bounded page-runtime memory only: no storage, provider work or automatic replay.
const entries = new Map<string, BrandRecoveryEntry>();
const listeners = new Set<() => void>();
const lifetime = 15 * 60 * 1000;
const emit = () => {
  for (const listener of listeners) listener();
};
const slot = (scope: BrandRecoveryScope) =>
  JSON.stringify([scope.key, scope.journey]);

export function useBrandRecoveryScope(journey: string): BrandRecoveryScope {
  const identity = useWorkspace();
  const auth = useAuth();
  const actor = identity.actor?.id;
  const workspace = identity.selectedWorkspace?.id;
  const role = identity.selectedWorkspace?.role;
  const key = JSON.stringify([
    auth.userId,
    auth.sessionId,
    actor,
    workspace,
    role,
  ]);
  const ready =
    auth.isLoaded === true &&
    auth.isSignedIn === true &&
    !!auth.sessionId &&
    identity.status === "ready" &&
    !!actor &&
    !!workspace;
  return {
    key,
    journey,
    authorized() {
      const current = identity.current();
      return (
        ready &&
        current.status === "ready" &&
        current.actor?.id === actor &&
        current.selectedWorkspace?.id === workspace &&
        current.selectedWorkspace?.role === role
      );
    },
  };
}
export function readBrandRecovery(
  scope: BrandRecoveryScope,
): BrandRecoveryEntry | null {
  if (typeof window === "undefined" || !scope.authorized()) return null;
  for (const [key, entry] of entries) {
    // The original current() closure also masks a departed auth epoch after A→B→A.
    if (
      entry.expiresAt <= Date.now() ||
      entry.scope.key !== scope.key ||
      !entry.scope.authorized()
    )
      entries.delete(key);
  }
  return entries.get(slot(scope)) ?? null;
}
export function retainBrandRecovery(
  scope: BrandRecoveryScope,
  value: Omit<BrandRecoveryEntry, "scope" | "expiresAt" | "busy">,
): BrandRecoveryEntry | null {
  if (typeof window === "undefined" || !scope.authorized()) return null;
  const existing = readBrandRecovery(scope);
  if (existing) return existing.command === value.command ? existing : null;
  if (entries.size >= 4) entries.delete(entries.keys().next().value ?? "");
  const entry = {
    ...value,
    scope,
    expiresAt: Date.now() + lifetime,
    busy: false,
  };
  entries.set(slot(scope), entry);
  return entry;
}
export function setBrandRecoveryBusy(
  entry: BrandRecoveryEntry | null,
  busy: boolean,
) {
  if (!entry || entries.get(slot(entry.scope)) !== entry) return;
  entry.busy = busy;
  emit();
}
export function clearBrandRecovery(entry: BrandRecoveryEntry | null) {
  if (!entry || entries.get(slot(entry.scope)) !== entry) return;
  entries.delete(slot(entry.scope));
  emit();
}
export function subscribeBrandRecovery(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
