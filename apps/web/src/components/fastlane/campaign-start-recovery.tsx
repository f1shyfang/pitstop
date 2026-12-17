"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import {
  idempotencyKey,
  usePlanningFetch,
} from "@/modules/planning/client/api";

// Only IDs, the exact ID-only command and timestamps are retained. No audience
// labels, campaign content, or credentials are written to device storage.
const PREFIX = "fastlane:campaign-start:v1:";
export const CAMPAIGN_START_RETRY_MS = 23 * 60 * 60 * 1000;
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Marker = {
  version: 1;
  key: string;
  body: string;
  at: number;
  campaignId?: string;
};
type Entry = {
  marker: Marker;
  pending: boolean;
  error: string;
  stored: string | null;
};
const memory = new Map<string, Entry>();
const listeners = new Set<() => void>();
function changed() {
  for (const listener of listeners) listener();
}
export function clearCampaignStartMemory() {
  memory.clear();
  changed();
}
function valid(value: unknown): value is Marker {
  if (!value || typeof value !== "object") return false;
  const m = value as Marker;
  if (
    m.version !== 1 ||
    typeof m.key !== "string" ||
    !m.key ||
    m.key.length > 200 ||
    typeof m.body !== "string" ||
    !Number.isFinite(m.at) ||
    (m.campaignId !== undefined && !uuid.test(m.campaignId))
  )
    return false;
  try {
    const body = JSON.parse(m.body);
    return (
      Object.keys(body).length === 1 &&
      uuid.test(body.audienceId) &&
      JSON.stringify({ audienceId: body.audienceId }) === m.body
    );
  } catch {
    return false;
  }
}
function read(scope: string): { raw: string | null; unreadable: boolean } {
  try {
    return { raw: sessionStorage.getItem(PREFIX + scope), unreadable: false };
  } catch {
    return { raw: null, unreadable: true };
  }
}

export function useCampaignStart(path: string, open: (id: string) => void) {
  const workspace = useWorkspace();
  const auth = useAuth();
  const fetchPlanning = usePlanningFetch();
  const [, render] = useState(0);
  const [memoryAllowed, setMemoryAllowed] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [localError, setLocalError] = useState("");
  const current = useRef({ workspace, auth, path });
  current.current = { workspace, auth, path };
  const mounted = useRef(true);
  const authority = (state = workspace) =>
    JSON.stringify([
      state.actor?.id,
      auth.sessionId,
      state.selectedWorkspace?.id,
      state.selectedWorkspace?.role,
      state.selectedWorkspace?.joinedAt,
    ]);
  const scope = authority();
  const ready =
    workspace.status === "ready" &&
    Boolean(
      workspace.actor?.id &&
        workspace.selectedWorkspace?.id &&
        auth.isLoaded &&
        auth.isSignedIn &&
        auth.sessionId,
    );
  const isCurrent = (generation: number, capturedPath: string) => {
    const live = current.current;
    const state = live.workspace.current();
    return (
      mounted.current &&
      live.path === capturedPath &&
      live.auth.sessionId === auth.sessionId &&
      live.auth.isLoaded &&
      live.auth.isSignedIn &&
      state.status === "ready" &&
      state.generation === generation &&
      authority(state) === scope
    );
  };
  const device = ready ? read(scope) : { raw: null, unreadable: false };
  let entry = ready ? memory.get(scope) : undefined;
  let malformed = false;
  if (!entry && device.raw) {
    try {
      const marker: unknown = JSON.parse(device.raw);
      if (device.raw.length <= 4096 && memory.size < 50 && valid(marker)) {
        entry = {
          marker,
          pending: false,
          error:
            "The earlier campaign start needs explicit review or exact retry.",
          stored: device.raw,
        };
        memory.set(scope, entry);
      } else malformed = true;
    } catch {
      malformed = true;
    }
  }
  const activeEntry = entry;
  const replaced = Boolean(
    activeEntry?.stored &&
      !device.unreadable &&
      device.raw !== activeEntry.stored,
  );
  const expired = Boolean(
    activeEntry &&
      (Date.now() < activeEntry.marker.at ||
        Date.now() - activeEntry.marker.at >= CAMPAIGN_START_RETRY_MS),
  );
  useEffect(() => {
    mounted.current = true;
    const listener = () => render((v) => v + 1);
    listeners.add(listener);
    return () => {
      mounted.current = false;
      listeners.delete(listener);
    };
  }, []);
  const reviewScope = useRef("");
  useEffect(() => {
    const next = JSON.stringify([scope, path]);
    if (reviewScope.current === next) return;
    reviewScope.current = next;
    setReviewed(false);
    setMemoryAllowed(false);
    setLocalError("");
  }, [scope, path]);
  const persist = (owned: Entry) => {
    try {
      const raw = sessionStorage.getItem(PREFIX + scope);
      if (raw !== owned.stored) return false;
      const next = JSON.stringify(owned.marker);
      sessionStorage.setItem(PREFIX + scope, next);
      owned.stored = next;
      return true;
    } catch {
      return false;
    }
  };
  const send = async (owned: Entry) => {
    if (
      !ready ||
      owned.pending ||
      memory.get(scope) !== owned ||
      (!owned.stored && !memoryAllowed) ||
      !isCurrent(workspace.generation, path)
    )
      return;
    if (
      Date.now() < owned.marker.at ||
      Date.now() - owned.marker.at >= CAMPAIGN_START_RETRY_MS
    ) {
      setLocalError(
        "The safe retry window has ended. Review saved campaigns before starting a separate campaign.",
      );
      return;
    }
    const latest = read(scope);
    if (!latest.unreadable && owned.stored && latest.raw !== owned.stored) {
      setLocalError(
        "Device recovery changed. Review saved campaigns before a separate start.",
      );
      return;
    }
    owned.pending = true;
    owned.error = "";
    setReviewed(false);
    changed();
    const generation = workspace.generation;
    try {
      const result = await fetchPlanning<{ id: string }>(
        "/api/planning/campaigns",
        {
          method: "POST",
          headers: { "Idempotency-Key": owned.marker.key },
          body: owned.marker.body,
        },
      );
      if (!result || typeof result.id !== "string" || !uuid.test(result.id))
        throw new Error("Invalid campaign acknowledgement");
      owned.marker.campaignId = result.id;
      persist(owned);
      if (memory.get(scope) === owned && isCurrent(generation, path))
        open(result.id);
    } catch {
      owned.error =
        "The campaign may already have been created. Retry the exact start to recover its ID; a separate start can create a duplicate.";
    } finally {
      owned.pending = false;
      changed();
    }
  };
  const start = (audienceId?: string) => {
    if (
      !ready ||
      !audienceId ||
      !uuid.test(audienceId) ||
      memory.has(scope) ||
      malformed ||
      (device.unreadable && !memoryAllowed)
    )
      return;
    if (memory.size >= 50) {
      setLocalError(
        "Too many campaign recovery records are held on this page. Review existing campaigns before continuing.",
      );
      return;
    }
    const now = read(scope);
    if (now.raw || (now.unreadable && !memoryAllowed)) {
      setLocalError(
        "Check existing campaign recovery before starting another campaign.",
      );
      return;
    }
    const owned: Entry = {
      marker: {
        version: 1,
        key: idempotencyKey(),
        body: JSON.stringify({ audienceId }),
        at: Date.now(),
      },
      pending: false,
      error: "",
      stored: null,
    };
    // Synchronous ownership precedes both storage and transport, including a
    // second activeEntry component or double-click in this same JavaScript turn.
    memory.set(scope, owned);
    const saved = persist(owned);
    changed();
    if (!saved && !memoryAllowed) {
      owned.error =
        "The retry key could not be saved on this device. Confirm page-memory-only recovery before sending.";
      changed();
      return;
    }
    void send(owned);
  };
  const separate = () => {
    if (replaced) return;
    if (
      !ready ||
      activeEntry?.pending ||
      !reviewed ||
      !isCurrent(workspace.generation, path)
    )
      return;
    try {
      const latest = sessionStorage.getItem(PREFIX + scope);
      if (latest !== device.raw) {
        setLocalError(
          "Device recovery changed. Read and review it again before clearing.",
        );
        render((v) => v + 1);
        setReviewed(false);
        return;
      }
      sessionStorage.removeItem(PREFIX + scope);
    } catch {
      if (!memoryAllowed) {
        setLocalError(
          "Device recovery is unavailable. Confirm page-memory-only recovery before continuing.",
        );
        return;
      }
    }
    memory.delete(scope);
    setReviewed(false);
    setLocalError("");
    changed();
  };
  return {
    start,
    blocked:
      !ready ||
      Boolean(activeEntry) ||
      malformed ||
      (device.unreadable && !memoryAllowed),
    panel: (
      <>
        {(device.unreadable || (activeEntry && !activeEntry.stored)) && (
          <p role="status">
            Device recovery is unavailable. Reloading this page can lose the
            campaign retry key. Check saved campaigns before a separate start.{" "}
            <label>
              <input
                type="checkbox"
                checked={memoryAllowed}
                onChange={(event) => setMemoryAllowed(event.target.checked)}
              />{" "}
              I reviewed saved campaigns; continue using page memory only (a
              separate start may create a duplicate)
            </label>
          </p>
        )}
        {(activeEntry || malformed) && (
          <section aria-label="Campaign start recovery">
            <p role="status">
              {activeEntry?.pending
                ? "Campaign start is pending. Do not start another copy."
                : activeEntry?.marker.campaignId
                  ? "Campaign creation was acknowledged. Open that campaign or deliberately start another."
                  : activeEntry?.error ||
                    "Device recovery could not be read safely. Review saved campaigns before a separate start."}
            </p>
            {activeEntry && (
              <p>
                Exact audience ID:{" "}
                {JSON.parse(activeEntry.marker.body).audienceId}
              </p>
            )}
            {expired && !activeEntry?.marker.campaignId && (
              <p>The safe retry window has ended. No command will be resent.</p>
            )}
            {replaced && (
              <p>
                Device recovery changed. Exact retry is unavailable until
                reviewed. Your earlier unresolved start may still exist.
                {!activeEntry?.pending && (
                  <button
                    type="button"
                    onClick={() => {
                      memory.delete(scope);
                      setReviewed(false);
                      changed();
                    }}
                  >
                    Read current campaign recovery
                  </button>
                )}
              </p>
            )}
            {activeEntry?.marker.campaignId && (
              <button
                type="button"
                disabled={!ready}
                onClick={() => {
                  if (
                    activeEntry.marker.campaignId &&
                    isCurrent(workspace.generation, path)
                  )
                    open(activeEntry.marker.campaignId);
                }}
              >
                Open created campaign
              </button>
            )}
            {activeEntry && !activeEntry.marker.campaignId && (
              <button
                type="button"
                disabled={
                  !ready ||
                  activeEntry.pending ||
                  expired ||
                  replaced ||
                  (!activeEntry.stored && !memoryAllowed)
                }
                onClick={() => void send(activeEntry)}
              >
                Retry exact campaign start
              </button>
            )}
            {!activeEntry?.pending && (
              <>
                <a href="/strategy">Review saved campaigns</a>
                <label>
                  <input
                    type="checkbox"
                    checked={reviewed}
                    onChange={(event) => setReviewed(event.target.checked)}
                  />{" "}
                  I reviewed saved campaigns and understand a separate start may
                  create another campaign.
                </label>
                <button
                  type="button"
                  disabled={!reviewed || !ready || replaced}
                  onClick={separate}
                >
                  Prepare a separate campaign
                </button>
              </>
            )}
          </section>
        )}
        {localError && <p role="alert">{localError}</p>}
      </>
    ),
  };
}
