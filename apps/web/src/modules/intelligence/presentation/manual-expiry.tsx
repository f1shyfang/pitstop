"use client";

import { createContext, type ReactNode, useContext, useState } from "react";

type Panel = "evidence" | "insights";
type Listener = (
  ids: ReadonlySet<string>,
  reason: "expired" | "removed",
) => void;

// Private to one actor, workspace, role and generation. The panels exchange
// IDs only. Receiving a signal cannot publish it back or start a read loop.
function createExpiryScope() {
  const known = new Set<string>();
  const removed = new Set<string>();
  const listeners = new Map<Panel, Listener>();
  return {
    has: (id: string) => known.has(id),
    isRemoved: (id: string) => removed.has(id),
    reportRemoved(panel: Panel, ids: Iterable<string>) {
      const added = new Set<string>();
      for (const id of ids)
        if (!removed.has(id)) {
          removed.add(id);
          known.add(id);
          added.add(id);
        }
      if (added.size)
        listeners.get(panel === "evidence" ? "insights" : "evidence")?.(
          added,
          "removed",
        );
    },
    report(panel: Panel, ids: Iterable<string>) {
      const added = new Set<string>();
      for (const id of ids)
        if (!known.has(id)) {
          known.add(id);
          added.add(id);
        }
      if (added.size)
        listeners.get(panel === "evidence" ? "insights" : "evidence")?.(
          added,
          "expired",
        );
    },
    subscribe(panel: Panel, listener: Listener) {
      listeners.set(panel, listener);
      return () => {
        if (listeners.get(panel) === listener) listeners.delete(panel);
      };
    },
  };
}
const Retention = createContext<ReturnType<typeof createExpiryScope> | null>(
  null,
);
export function ManualExpiryScope({ children }: { children: ReactNode }) {
  const [expiry] = useState(createExpiryScope);
  return <Retention.Provider value={expiry}>{children}</Retention.Provider>;
}
export function useManualExpiry() {
  return useContext(Retention);
}
