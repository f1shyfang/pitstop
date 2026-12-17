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
  markerStored?: boolean;
  childId?: string;
  phase?: "parent" | "variant";
  parentId?: string;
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
    if (entry.scope.key !== scope.key || !entry.scope.authorized()) {
      entries.delete(key);
      continue;
    }
    if (entry.expiresAt <= Date.now() && !entry.write?.busy) {
      rememberUnavailable(key, entry.scope);
      if (entry.write) entry.value = undefined;
      else entries.delete(key);
    }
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
  const owned = () =>
    current.current &&
    entries.get(slot(scope)) === current.current &&
    current.current.scope.authorized() &&
    scope.authorized()
      ? current.current
      : null;
  return {
    restored,
    denied: Boolean(initial?.denied),
    unavailable: unavailable.has(slot(scope)),
    write: owned()?.write,
    hasInitialWrite: () => owned()?.write?.kind === "initial",
    currentWrite: () => owned()?.write,
    authorized: scope.authorized,
    put(value: T) {
      if (!scope.authorized() || current.current?.denied) return false;
      let entry = owned();
      if (!entry) {
        // A stale mounted owner must not replace a newer entry at this slot.
        if (entries.has(slot(scope))) return false;
        if (entries.size >= 4) {
          const victim = [...entries].find(([, candidate]) => !candidate.write);
          if (!victim) return false;
          rememberUnavailable(victim[0], victim[1].scope);
          entries.delete(victim[0]);
        }
        unavailable.delete(slot(scope));
        entry = { scope, expiresAt: Date.now() + 15 * 60 * 1000, value };
        entries.set(slot(scope), entry);
        current.current = entry;
      } else {
        entry.value = value;
        entry.expiresAt = Date.now() + 15 * 60 * 1000;
      }
      return true;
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
      const entry = owned();
      if (entry) {
        if (entry.write) {
          // Discarding local text cannot authorize another unkeyed write.
          entry.value = undefined;
          entry.expiresAt = Date.now();
          rememberUnavailable(slot(scope), entry.scope);
        } else {
          entries.delete(slot(scope));
          unavailable.delete(slot(scope));
          current.current = null;
        }
        emit();
      }
    },
    hold(kind: HeldWrite["kind"], receipt?: VariantCreationReceipt) {
      const entry = owned();
      const refused = {
        admitted: false,
        parentKnown(_id: string) {},
        variantSent() {},
        finish(_id?: string) {},
        abort() {},
        recordMarker(_stored: boolean) {},
      };
      const previous = entry?.write;
      if (
        !entry ||
        (previous &&
          (kind !== "child" ||
            previous.kind !== "child" ||
            previous.busy ||
            !receipt ||
            previous.receipt?.creationId !== receipt.creationId ||
            previous.receipt.requestHash !== receipt.requestHash))
      )
        return refused;
      const write: HeldWrite = {
        kind,
        receipt,
        busy: true,
        ...(kind === "initial" ? { phase: "parent" as const } : {}),
      };
      entry.write = write;
      emit();
      const owns = () =>
        entries.get(slot(scope)) === entry && entry.write === write;
      return {
        admitted: true,
        parentKnown(id: string) {
          if (owns() && kind === "initial") write.parentId = id;
        },
        variantSent() {
          if (owns() && kind === "initial") write.phase = "variant";
        },
        abort() {
          if (owns()) {
            entry.write = previous;
            emit();
          }
        },
        recordMarker(stored: boolean) {
          if (owns()) write.markerStored = stored;
        },
        finish(childId?: string) {
          if (!owns()) return;
          write.busy = false;
          write.childId = childId;
          entry.expiresAt = Date.now() + 15 * 60 * 1000;
          if (kind === "initial") {
            if (write.phase === "parent" && write.parentId)
              entry.write = undefined;
          }
          emit();
        },
      };
    },
    acknowledge(receipt?: VariantCreationReceipt) {
      const entry = owned();
      if (!entry) return false;
      if (
        entry.write?.kind === "child" &&
        (entry.write.busy ||
          !receipt ||
          entry.write.receipt?.creationId !== receipt.creationId ||
          entry.write.receipt.requestHash !== receipt.requestHash)
      )
        return false;
      entry.write = undefined;
      emit();
      return true;
    },
  };
}
