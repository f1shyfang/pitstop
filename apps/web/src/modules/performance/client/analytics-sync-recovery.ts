import { z } from "zod";
export const syncRecoveryStorageKey = "fastlane.performance.sync.v1";
export const syncRecoveryTtl = 24 * 60 * 60 * 1000;
const instant = z.iso.datetime();
export const syncMarkerSchema = z
  .object({
    v: z.literal(1),
    context: z.string().regex(/^[a-f0-9]{64}$/),
    nonce: z.uuid(),
    key: z.uuid(),
    sourceId: z.uuid(),
    from: instant,
    to: instant,
    createdAt: z.number().int().nonnegative(),
    runId: z.uuid().optional(),
    replayBlocked: z.literal(true).optional(),
  })
  .strict()
  .refine((value) => {
    const span = Date.parse(value.to) - Date.parse(value.from);
    return span > 0 && span <= 366 * 86400000;
  });
export type SyncMarker = z.infer<typeof syncMarkerSchema>;
export type SyncRange = { from: string; to: string };
export async function syncContextHash(values: readonly string[]) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      JSON.stringify(["performance-sync-v1", ...values]),
    ),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
// Even the storage getter can throw. Remember only the refused selection's
// identity in this tab before any I/O, without retaining its replay key.
const refusedInMemory = new WeakMap<
  Window,
  Pick<SyncMarker, "context" | "nonce">
>();
export function readSyncMarker(context: string) {
  const raw = sessionStorage.getItem(syncRecoveryStorageKey);
  if (raw === null) return { marker: null, raw, warning: "" };
  let parsed: ReturnType<typeof syncMarkerSchema.safeParse>;
  try {
    parsed = syncMarkerSchema.safeParse(
      raw.length <= 2048 ? JSON.parse(raw) : null,
    );
  } catch {
    parsed = syncMarkerSchema.safeParse(null);
  }
  if (!parsed.success)
    return {
      marker: null,
      raw,
      warning:
        "Saved sync recovery is invalid. It was left unchanged. New requests can be recovered only in this view.",
    };
  if (parsed.data.context !== context) {
    if (sessionStorage.getItem(syncRecoveryStorageKey) === raw)
      sessionStorage.removeItem(syncRecoveryStorageKey);
    return { marker: null, raw: null, warning: "" };
  }
  if (
    parsed.data.createdAt > Date.now() + 5000 ||
    (Date.now() - parsed.data.createdAt >= syncRecoveryTtl &&
      !parsed.data.runId)
  ) {
    if (sessionStorage.getItem(syncRecoveryStorageKey) === raw)
      sessionStorage.removeItem(syncRecoveryStorageKey);
    return {
      marker: null,
      raw: null,
      warning:
        "Saved sync recovery expired. Check your source before deliberately starting another sync.",
    };
  }
  const refused = refusedInMemory.get(window);
  if (refused?.context === context && refused.nonce === parsed.data.nonce)
    parsed.data.replayBlocked = true;
  return {
    marker: parsed.data,
    raw,
    warning:
      Date.now() - parsed.data.createdAt >= syncRecoveryTtl
        ? "The sync replay window expired. The selected run remains available for current status reads."
        : "",
  };
}
export function writeSyncMarker(expected: string | null, marker: SyncMarker) {
  if (marker.replayBlocked)
    refusedInMemory.set(window, {
      context: marker.context,
      nonce: marker.nonce,
    });
  if (sessionStorage.getItem(syncRecoveryStorageKey) !== expected) return false;
  try {
    sessionStorage.setItem(syncRecoveryStorageKey, JSON.stringify(marker));
  } catch (error) {
    if (marker.replayBlocked && expected !== null) {
      try {
        removeSyncMarker(expected);
      } catch {
        // The in-memory refusal still applies if storage remains read-only.
      }
    }
    throw error;
  }
  return true;
}
export function removeSyncMarker(expected: string | null) {
  if (expected === null) return true;
  const stored = sessionStorage.getItem(syncRecoveryStorageKey);
  if (stored === null) return true;
  if (stored !== expected) return false;
  sessionStorage.removeItem(syncRecoveryStorageKey);
  return true;
}
