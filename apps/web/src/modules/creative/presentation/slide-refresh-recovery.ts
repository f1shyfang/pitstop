"use client";
import { useRef, useState, useSyncExternalStore } from "react";
import type { VariantCreationReceipt } from "../domain/variant-creation";
import {
  type BrandRecoveryScope,
  useBrandRecoveryScope,
} from "./reviewed-brand-recovery";

type HeldWrite = {
  kind: "initial" | "child";
  busy: boolean;
  receipt?: VariantCreationReceipt;
  childId?: string;
};
type Entry = {
  scope: BrandRecoveryScope;
  expiresAt: number;
  value: unknown;
  write?: HeldWrite;
  denied?: boolean;
};
const entries = new Map<string, Entry>();
const unavailable = new Map<string, BrandRecoveryScope>();
function rememberUnavailable(key: string, scope: BrandRecoveryScope) {
  if (unavailable.size >= 4)
    unavailable.delete(unavailable.keys().next().value ?? "");
  unavailable.set(key, scope);
}
const listeners = new Set<() => void>();
let revision = 0;
function emit() {
  revision++;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
const slot = (scope: BrandRecoveryScope) =>
  JSON.stringify([scope.key, scope.journey]);
function read(scope: BrandRecoveryScope): Entry | null {
  if (typeof window === "undefined" || !scope.authorized()) return null;
  for (const [key, original] of unavailable)
    if (original.key !== scope.key || !original.authorized())
      unavailable.delete(key);
  for (const [key, entry] of entries) {
    if (
      entry.expiresAt <= Date.now() &&
      entry.scope.key === scope.key &&
      entry.scope.authorized()
    )
      rememberUnavailable(key, entry.scope);
    if (
      entry.expiresAt <= Date.now() ||
      entry.scope.key !== scope.key ||
      !entry.scope.authorized()
    )
      entries.delete(key);
  }
  return entries.get(slot(scope)) ?? null;
}
/** Short-lived page memory only. Original authority closures prevent A→B→A revival. */
export function useSlideRecovery<T>(journey: string) {
  const scope = useBrandRecoveryScope(`slide-draft:${journey}`);
  const [initial] = useState(() => read(scope));
  const [restored] = useState(() => initial?.value as T | undefined);
  const current = useRef(initial);
  useSyncExternalStore(
    subscribe,
    () => revision,
    () => 0,
  );
  const active = () =>
    current.current &&
    entries.get(slot(scope)) === current.current &&
    current.current.scope.authorized() &&
    scope.authorized() &&
    current.current.expiresAt > Date.now()
      ? current.current
      : null;
  return {
    restored,
    denied: Boolean(initial?.denied),
    unavailable: unavailable.has(slot(scope)),
    write: active()?.write,
    authorized: scope.authorized,
    put(value: T) {
      if (!scope.authorized() || current.current?.denied) return;
      let entry = active();
      if (!entry) {
        if (entries.size >= 4) {
          const key = entries.keys().next().value ?? "";
          const evicted = entries.get(key);
          if (evicted) rememberUnavailable(key, evicted.scope);
          entries.delete(key);
        }
        unavailable.delete(slot(scope));
        entry = { scope, expiresAt: Date.now() + 15 * 60 * 1000, value };
        entries.set(slot(scope), entry);
        current.current = entry;
      } else entry.value = value;
    },
    retireDenied() {
      const entry = current.current;
      if (!entry || entries.get(slot(scope)) !== entry) return;
      entry.denied = true;
      rememberUnavailable(slot(scope), entry.scope);
      entries.delete(slot(scope));
      emit();
    },
    clear() {
      const entry = active();
      if (entry) {
        entries.delete(slot(scope));
        unavailable.delete(slot(scope));
        current.current = null;
        emit();
      }
    },
    hold(kind: HeldWrite["kind"], receipt?: VariantCreationReceipt) {
      const entry = active();
      if (!entry) return { finish(_childId?: string) {} };
      const write: HeldWrite = { kind, receipt, busy: true };
      entry.write = write;
      emit();
      return {
        finish(childId?: string) {
          if (entries.get(slot(scope)) !== entry || entry.write !== write)
            return;
          write.busy = false;
          write.childId = childId;
          emit();
        },
      };
    },
    acknowledge() {
      const entry = active();
      if (entry) {
        entry.write = undefined;
        emit();
      }
    },
  };
}
