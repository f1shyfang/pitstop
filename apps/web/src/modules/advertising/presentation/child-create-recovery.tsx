"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { ApiError } from "@/lib/client/api-fetch";
import {
  type ChildCreateBody,
  type ChildCreateOperation,
  type ChildCreateReceipt,
  childCreateAdBodySchema,
  childCreateAdSetBodySchema,
  childCreateCommandText,
  childCreateReceiptSchema,
  childCreateRequestKeySchema,
} from "../application/child-create-contract";

const markerSchema = z
  .object({
    version: z.literal(1),
    scopeDigest: z.string().regex(/^[0-9a-f]{64}$/),
    operation: z.enum(["adset.create", "ad.create"]),
    campaignId: z.uuid(),
    adSetId: z.uuid().nullable(),
    requestKey: childCreateRequestKeySchema,
    commandHash: z.string().regex(/^[0-9a-f]{64}$/),
    expectedRevision: z.number().int().positive().max(8999999999999999),
    acknowledgedReceipt: childCreateReceiptSchema.optional(),
  })
  .strict();
export type ChildCreateMarker = z.infer<typeof markerSchema>;
export async function childCreationHash(text: string) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(hash), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
}
export function childCreationPath(
  marker: Pick<ChildCreateMarker, "operation" | "campaignId" | "adSetId">,
) {
  const base = `/api/advertising/:workspaceId/campaigns/${encodeURIComponent(marker.campaignId)}/ad-sets`;
  return marker.operation === "adset.create"
    ? base
    : `${base}/${encodeURIComponent(marker.adSetId ?? "")}/ads`;
}
export function verifyChildCreationReceipt(
  value: unknown,
  marker: ChildCreateMarker,
) {
  const receipt = childCreateReceiptSchema.parse(value);
  if (
    receipt.operation !== marker.operation ||
    receipt.requestKey !== marker.requestKey ||
    receipt.commandHash !== marker.commandHash ||
    receipt.campaignId !== marker.campaignId ||
    receipt.campaignRevisionAfterCreate !== marker.expectedRevision + 1 ||
    (marker.operation === "adset.create"
      ? receipt.adSetId !== receipt.childId
      : receipt.adSetId !== marker.adSetId)
  )
    throw Error("Unverified creation receipt.");
  return receipt;
}
export function hierarchyContainsCreation(
  value: unknown,
  marker: ChildCreateMarker,
  receipt?: ChildCreateReceipt,
) {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  if (
    row.id !== marker.campaignId ||
    !Number.isSafeInteger(row.revision) ||
    Number(row.revision) < marker.expectedRevision + 1 ||
    !Array.isArray(row.adSets)
  )
    return false;
  if (!receipt) return true;
  const set = row.adSets.find(
    (value: unknown) =>
      value &&
      typeof value === "object" &&
      (value as { id?: unknown }).id === receipt.adSetId,
  );
  return Boolean(
    set &&
      (marker.operation === "adset.create" ||
        (Array.isArray(set.ads) &&
          set.ads.some((ad: { id?: unknown }) => ad.id === receipt.childId))),
  );
}
type Props = {
  operation: ChildCreateOperation;
  scopeKey: string;
  actorId: string;
  workspaceId: string;
  sessionId: string;
  membershipKey?: string;
  owner: boolean;
  authorityValid: () => boolean;
  campaignId: string | null;
  canCreate: boolean;
  request: <T>(path: string, init?: RequestInit) => Promise<T>;
  readCreationReceipt: <T>(path: string, init?: RequestInit) => Promise<T>;
  readCurrent: (minimum: number) => Promise<unknown>;
  onStatus: (message: string) => void;
  onCurrentVerified: () => boolean | undefined | Promise<boolean | undefined>;
};
type Intent = {
  body: string;
  onConfirmed?: () => boolean | undefined | Promise<boolean | undefined>;
};
type Frame = {
  key: string;
  alive: boolean;
  busy: boolean;
  blocked: boolean;
  storageKey: string;
  memoryKey: string;
  raw: string | null;
  marker: ChildCreateMarker | null;
  intent: Intent | null;
  receipt: ChildCreateReceipt | null;
  uncertain: boolean;
  controllers: Set<AbortController>;
};
// Page-local IDs and receipt facts only. Never retain private inputs, callbacks,
// transport closures or authority. No automatic checks or redispatch on restore.
type Metadata = {
  marker: ChildCreateMarker;
  raw: string | null;
  receipt: ChildCreateReceipt | null;
};
const pageMetadata = new Map<string, Metadata>();
// A definitive first refusal can outlast a failed storage removal. Only the
// identical ID-only record in the same membership can be cleared on a later read.
const refusedMarkers = new Map<string, string>();
export function clearChildCreatePageMetadata() {
  pageMetadata.clear();
  refusedMarkers.clear();
}
function readCreationMarker(frame: Frame) {
  const raw = sessionStorage.getItem(frame.storageKey);
  const refused = refusedMarkers.get(frame.memoryKey);
  if (refused === undefined) return raw;
  if (raw !== refused) {
    refusedMarkers.delete(frame.memoryKey);
    return raw;
  }
  try {
    sessionStorage.removeItem(frame.storageKey);
    refusedMarkers.delete(frame.memoryKey);
  } catch {
    // Keep the comparison for the next read. This exact request was refused.
  }
  return null;
}
function rememberRefusal(frame: Frame) {
  if (frame.raw === null) return;
  if (refusedMarkers.size >= 100 && !refusedMarkers.has(frame.memoryKey)) {
    const oldest = refusedMarkers.keys().next();
    if (!oldest.done) refusedMarkers.delete(oldest.value);
  }
  refusedMarkers.set(frame.memoryKey, frame.raw);
}
function remember(frame: Frame) {
  if (pageMetadata.size >= 100 && !pageMetadata.has(frame.memoryKey)) return;
  if (frame.marker && frame.memoryKey)
    pageMetadata.set(frame.memoryKey, {
      marker: { ...frame.marker },
      raw: frame.raw,
      receipt: frame.receipt ? { ...frame.receipt } : null,
    });
}
function restoreMarker(frame: Frame, marker: ChildCreateMarker) {
  frame.marker = marker;
  frame.receipt = marker.acknowledgedReceipt ?? null;
  frame.uncertain = true;
  remember(frame);
}
function sameReceipt(a: ChildCreateReceipt, b: ChildCreateReceipt) {
  return JSON.stringify(a) === JSON.stringify(b);
}
function definitiveRefusal(error: unknown, operation: ChildCreateOperation) {
  if (!(error instanceof ApiError)) return false;
  if ([400, 422].includes(error.status)) return true;
  if (error.status === 413 && error.code === "VALIDATION_ERROR") return true;
  return (
    error.status === 409 &&
    error.code === "CONFLICT" &&
    error.message ===
      (operation === "adset.create"
        ? "A campaign can contain at most 100 ad sets."
        : "The ad set or campaign has reached its supported ad limit.")
  );
}
type View = {
  scope: string;
  loading: boolean;
  busy: boolean;
  marker: ChildCreateMarker | null;
  hasBody: boolean;
  receipt: boolean;
  error: string;
  warning: string;
  canRetire: boolean;
  blocked: boolean;
};
const empty = (scope: string): View => ({
  scope,
  loading: true,
  busy: false,
  marker: null,
  hasBody: false,
  receipt: false,
  error: "",
  warning: "",
  canRetire: false,
  blocked: false,
});
export function useChildCreateRecovery(props: Props) {
  const live = useRef(props);
  live.current = props;
  const frameRef = useRef<Frame | null>(null);
  const [state, setState] = useState<View>(() => empty(props.scopeKey));
  const current = useCallback(
    (frame: Frame) =>
      frame.alive &&
      frameRef.current === frame &&
      live.current.scopeKey === frame.key &&
      live.current.owner &&
      live.current.authorityValid(),
    [],
  );
  const show = useCallback(
    (frame: Frame, patch: Partial<View>) => {
      if (current(frame))
        setState((previous) => ({ ...previous, ...patch, scope: frame.key }));
    },
    [current],
  );
  const validMarker = useCallback((raw: string, digest: string) => {
    if (raw.length > 2048) throw Error("Oversized recovery marker.");
    const value = markerSchema.parse(JSON.parse(raw));
    if (
      value.scopeDigest !== digest ||
      value.operation !== live.current.operation ||
      value.campaignId !== live.current.campaignId ||
      (value.operation === "adset.create" && value.adSetId !== null) ||
      (value.operation === "ad.create" && value.adSetId === null)
    )
      throw Error("Invalid recovery scope.");
    if (value.acknowledgedReceipt)
      verifyChildCreationReceipt(value.acknowledgedReceipt, value);
    return value;
  }, []);
  useEffect(() => {
    const frame: Frame = {
      key: props.scopeKey,
      alive: true,
      busy: false,
      blocked: false,
      storageKey: "",
      memoryKey: "",
      raw: null,
      marker: null,
      intent: null,
      receipt: null,
      uncertain: false,
      controllers: new Set(),
    };
    frameRef.current = frame;
    setState(empty(props.scopeKey));
    if (!props.owner || !props.campaignId) {
      setState({ ...empty(props.scopeKey), loading: false, blocked: true });
      return () => {
        frame.alive = false;
      };
    }
    void (async () => {
      try {
        const digest = await childCreationHash(
          JSON.stringify([
            "advertising.child-create-authority.v1",
            props.actorId.toLowerCase(),
            props.workspaceId.toLowerCase(),
            props.sessionId,
            "owner",
          ]),
        );
        if (!current(frame)) return;
        frame.storageKey = `advertising.child-create.v1:${digest}:${props.campaignId}:${props.operation}`;
        frame.memoryKey = `${frame.storageKey}:${props.membershipKey ?? ""}`;
        const saved = pageMetadata.get(frame.memoryKey);
        if (saved) {
          frame.marker = { ...saved.marker };
          frame.raw = saved.raw;
          frame.receipt = saved.receipt;
          frame.uncertain = true;
        }
        let observedRaw: string | null | undefined;
        try {
          const raw = readCreationMarker(frame);
          observedRaw = raw;
          if (saved && raw !== null && raw !== saved.raw) {
            const other = validMarker(raw, digest);
            if (
              other.requestKey !== saved.marker.requestKey ||
              other.commandHash !== saved.marker.commandHash ||
              (saved.receipt &&
                other.acknowledgedReceipt &&
                !sameReceipt(saved.receipt, other.acknowledgedReceipt))
            )
              throw Error("Conflicting recovery");
            frame.raw = raw;
            if (!frame.receipt)
              frame.receipt = other.acknowledgedReceipt ?? null;
          } else if (!saved) {
            frame.raw = raw;
            if (raw !== null) restoreMarker(frame, validMarker(raw, digest));
          }
          if (saved) remember(frame);
          show(frame, {
            loading: false,
            marker: frame.marker,
            receipt: Boolean(frame.receipt),
            warning:
              saved && raw === null
                ? "The device marker is missing. Page-local receipt metadata still blocks a new creation. Re-enter original details or check the original receipt; reloading can lose this recovery."
                : "",
          });
        } catch {
          if (frame.marker) {
            remember(frame);
            if (observedRaw !== undefined && observedRaw !== null) {
              frame.blocked = true;
              show(frame, {
                loading: false,
                blocked: true,
                marker: frame.marker,
                receipt: Boolean(frame.receipt),
                error:
                  "Stored creation recovery is invalid. Check the current hierarchy before seeking recovery support.",
              });
            } else
              show(frame, {
                loading: false,
                marker: frame.marker,
                receipt: Boolean(frame.receipt),
                warning:
                  "Device recovery is unavailable or changed. Page-local metadata blocks another creation. Check the original receipt; reloading can lose this recovery.",
              });
          } else if (frame.raw !== null) {
            frame.blocked = true;
            show(frame, {
              loading: false,
              blocked: true,
              error:
                "Stored creation recovery is invalid. Check the current hierarchy before seeking recovery support.",
            });
          } else
            show(frame, {
              loading: false,
              warning:
                "Recovery after reloading this page is unavailable. Keep this page open for an exact retry.",
            });
        }
      } catch {
        frame.blocked = true;
        show(frame, {
          loading: false,
          blocked: true,
          error:
            "Secure creation verification is unavailable. Reload this page to retry.",
        });
      }
    })();
    return () => {
      frame.alive = false;
      for (const controller of frame.controllers) controller.abort();
    };
  }, [
    props.scopeKey,
    props.actorId,
    props.workspaceId,
    props.sessionId,
    props.membershipKey,
    props.owner,
    props.campaignId,
    props.operation,
    current,
    show,
    validMarker,
  ]);
  const view = state.scope === props.scopeKey ? state : empty(props.scopeKey);
  function clearOwn(frame: Frame, refused = false) {
    try {
      const raw = readCreationMarker(frame);
      if (raw !== null && raw === frame.raw)
        sessionStorage.removeItem(frame.storageKey);
      else if (raw !== null) {
        frame.blocked = true;
        let error =
          "Stored creation recovery changed and cannot be verified. Seek recovery support before a new creation.";
        try {
          validMarker(raw, frame.marker?.scopeDigest ?? "");
          error =
            "Another creation request is retained. Check its original receipt.";
        } catch {
          /* Keep both the original ownership and the device record. */
        }
        show(frame, {
          blocked: true,
          canRetire: false,
          error,
          warning: frame.receipt
            ? "The original acknowledged receipt remains retained. No record is reassigned or overwritten."
            : "The original unconfirmed request remains retained. No record is reassigned or overwritten.",
        });
        remember(frame);
        return false;
      }
    } catch {
      if (refused) rememberRefusal(frame);
    }
    if (
      pageMetadata.get(frame.memoryKey)?.marker.requestKey ===
      frame.marker?.requestKey
    )
      pageMetadata.delete(frame.memoryKey);
    frame.raw = null;
    frame.marker = null;
    frame.intent = null;
    frame.receipt = null;
    frame.uncertain = false;
    show(frame, {
      marker: null,
      hasBody: false,
      receipt: false,
      canRetire: false,
      error: "",
    });
    return true;
  }
  async function complete(frame: Frame, receipt: ChildCreateReceipt) {
    if (!current(frame) || !frame.marker) return;
    if (frame.receipt && !sameReceipt(frame.receipt, receipt))
      throw Error("Contradictory creation receipt.");
    frame.receipt = receipt;
    frame.marker = { ...frame.marker, acknowledgedReceipt: receipt };
    try {
      if (sessionStorage.getItem(frame.storageKey) === frame.raw) {
        const raw = JSON.stringify(frame.marker);
        sessionStorage.setItem(frame.storageKey, raw);
        frame.raw = raw;
      }
    } catch {
      /* The receipt remains in scoped page metadata. */
    }
    remember(frame);
    show(frame, { receipt: true, canRetire: false });
    const marker = frame.marker;
    const row = await live.current.readCurrent(
      receipt.campaignRevisionAfterCreate,
    );
    if (!current(frame)) return;
    if (!hierarchyContainsCreation(row, marker, receipt))
      throw Error("Current created child is not verified.");
    const onConfirmed =
      frame.intent?.onConfirmed ?? live.current.onCurrentVerified;
    if (!clearOwn(frame)) return;
    let notify: boolean | undefined;
    try {
      notify = await onConfirmed?.();
    } catch {
      show(frame, {
        error:
          "Creation verified. The campaign list could not be reloaded. Refresh drafts.",
      });
      return;
    }
    if (current(frame) && notify !== false)
      live.current.onStatus(
        `${marker.operation === "adset.create" ? "Ad set" : "Ad"} creation verified. Current hierarchy reloaded. No provider action was taken.`,
      );
  }
  async function post(frame: Frame) {
    if (!current(frame) || !frame.marker || !frame.intent || frame.receipt)
      return;
    const marker = frame.marker,
      hadUncertainty = frame.uncertain;
    const controller = new AbortController();
    frame.controllers.add(controller);
    try {
      const value = await live.current.request<unknown>(
        childCreationPath(marker),
        {
          method: "POST",
          headers: { "Idempotency-Key": marker.requestKey },
          body: frame.intent.body,
          signal: controller.signal,
        },
      );
      if (!current(frame)) return;
      if (!value || typeof value !== "object")
        throw Error("Unverified creation response.");
      const child = value as Record<string, unknown>;
      const receipt = verifyChildCreationReceipt(child.creationReceipt, marker);
      if (
        child.id !== receipt.childId ||
        typeof child.replayed !== "boolean" ||
        (child.campaignId !== undefined &&
          child.campaignId !== marker.campaignId) ||
        (marker.operation === "ad.create" &&
          child.adSetId !== undefined &&
          child.adSetId !== marker.adSetId)
      )
        throw Error("Unverified created child.");
      await complete(frame, receipt);
    } catch (error) {
      if (!current(frame)) return;
      if (
        !hadUncertainty &&
        !frame.receipt &&
        definitiveRefusal(error, marker.operation)
      ) {
        clearOwn(frame, true);
        live.current.onStatus(
          error instanceof Error ? error.message : "Creation refused.",
        );
      } else {
        frame.uncertain = true;
        remember(frame);
        show(frame, {
          error: frame.receipt
            ? "Creation is acknowledged. Reload its receipt and current hierarchy before another creation."
            : "Creation is unconfirmed. Retry the original request or check its receipt. Current form edits are retained.",
        });
      }
    } finally {
      frame.controllers.delete(controller);
      controller.abort();
    }
  }
  async function run(action: (frame: Frame) => Promise<void>) {
    const frame = frameRef.current;
    if (!frame || !current(frame) || frame.busy) return;
    frame.busy = true;
    show(frame, { busy: true, error: "", canRetire: false });
    try {
      await action(frame);
    } catch {
      if (current(frame))
        show(frame, {
          error:
            "Creation recovery could not be verified. Keep the original request for retry.",
        });
    } finally {
      frame.busy = false;
      show(frame, { busy: false });
    }
  }
  async function create(
    body: ChildCreateBody,
    adSetId: string | null,
    onConfirmed?: () => boolean | undefined | Promise<boolean | undefined>,
  ) {
    const frame = frameRef.current;
    if (
      !frame ||
      !current(frame) ||
      frame.busy ||
      frame.marker ||
      frame.blocked ||
      view.loading ||
      !live.current.canCreate
    )
      return;
    if (pageMetadata.size >= 100 && !pageMetadata.has(frame.memoryKey)) {
      show(frame, {
        error:
          "Too many unresolved page recovery records. Check existing receipts before another creation.",
      });
      return;
    }
    const ownerProps = live.current;
    await run(async (frame) => {
      const parsed = (
        ownerProps.operation === "adset.create"
          ? childCreateAdSetBodySchema
          : childCreateAdBodySchema
      ).parse(body);
      if (
        (ownerProps.operation === "adset.create" && adSetId !== null) ||
        (ownerProps.operation === "ad.create" && !adSetId)
      )
        throw Error("Select the exact parent.");
      const digestScope = frame.storageKey.split(":")[1];
      const commandText = childCreateCommandText({
        operation: ownerProps.operation,
        workspaceId: ownerProps.workspaceId,
        actorId: ownerProps.actorId,
        campaignId: ownerProps.campaignId ?? "",
        adSetId,
        body: parsed,
      });
      const bodyText = JSON.stringify(parsed);
      const commandHash = await childCreationHash(commandText);
      if (!current(frame)) return;
      const marker: ChildCreateMarker = {
        version: 1,
        scopeDigest: digestScope,
        operation: ownerProps.operation,
        campaignId: ownerProps.campaignId ?? "",
        adSetId,
        requestKey: crypto.randomUUID(),
        commandHash,
        expectedRevision: parsed.expectedRevision,
      };
      const raw = JSON.stringify(marker);
      try {
        const existing = readCreationMarker(frame);
        if (existing !== frame.raw) {
          frame.raw = existing;
          frame.blocked = true;
          if (existing !== null) {
            try {
              restoreMarker(frame, validMarker(existing, digestScope));
              frame.blocked = false;
              show(frame, {
                marker: frame.marker,
                receipt: Boolean(frame.receipt),
                hasBody: false,
                error:
                  "Another creation request is retained. Check its receipt first.",
              });
            } catch {
              show(frame, {
                blocked: true,
                error:
                  "Stored creation recovery changed and cannot be verified. Review the current hierarchy and seek recovery support.",
              });
            }
          } else
            show(frame, {
              blocked: true,
              error:
                "Creation recovery changed. Reload before creating another request.",
            });
          return;
        }
        sessionStorage.setItem(frame.storageKey, raw);
        frame.raw = raw;
      } catch {
        show(frame, {
          warning:
            "Recovery after reloading this page is unavailable. Keep this page open for an exact retry.",
        });
      }
      frame.marker = marker;
      frame.intent = { body: bodyText, onConfirmed };
      frame.uncertain = false;
      remember(frame);
      show(frame, { marker, hasBody: true, receipt: false, canRetire: false });
      await post(frame);
    });
  }
  async function retry() {
    await run(async (frame) => {
      if (frame.intent && frame.marker && !frame.receipt) await post(frame);
    });
  }
  async function check() {
    await run(async (frame) => {
      const marker = frame.marker;
      if (!marker) return;
      const read = () =>
        live.current.readCreationReceipt<unknown>(childCreationPath(marker), {
          headers: { "Idempotency-Key": marker.requestKey },
        });
      try {
        const receipt = verifyChildCreationReceipt(await read(), marker);
        if (current(frame)) await complete(frame, receipt);
      } catch (error) {
        if (!current(frame)) return;
        if (error instanceof ApiError && error.status === 404) {
          if (frame.receipt) {
            show(frame, {
              receipt: true,
              canRetire: false,
              error:
                "Creation is acknowledged but its receipt read is contradictory. Keep the original acknowledged receipt and retry readback; retirement is unavailable.",
            });
            return;
          }
          show(frame, {
            error:
              "No creation receipt was found. The original request may still be unresolved.",
          });
          const row = await live.current.readCurrent(
            marker.expectedRevision + 1,
          );
          if (!current(frame) || !hierarchyContainsCreation(row, marker))
            return;
          try {
            const receipt = verifyChildCreationReceipt(await read(), marker);
            if (current(frame)) await complete(frame, receipt);
          } catch (later) {
            if (!current(frame)) return;
            if (later instanceof ApiError && later.status === 404)
              show(frame, {
                canRetire: Boolean(frame.intent),
                error: frame.intent
                  ? "The current campaign advanced beyond this request and its receipt is still absent. You can explicitly retire this stale request."
                  : "The campaign advanced and its receipt is absent. Verify the re-entered original details before checking retirement.",
              });
            else throw later;
          }
        } else throw error;
      }
    });
  }
  async function restore(body: ChildCreateBody, adSetId: string | null) {
    await run(async (frame) => {
      const marker = frame.marker;
      if (!marker || frame.receipt) return;
      const parsed = (
        marker.operation === "adset.create"
          ? childCreateAdSetBodySchema
          : childCreateAdBodySchema
      ).parse({ ...body, expectedRevision: marker.expectedRevision });
      const text = childCreateCommandText({
        operation: marker.operation,
        workspaceId: live.current.workspaceId,
        actorId: live.current.actorId,
        campaignId: marker.campaignId,
        adSetId,
        body: parsed,
      });
      const bodyText = JSON.stringify(parsed);
      const hash = await childCreationHash(text);
      if (!current(frame)) return;
      if (hash !== marker.commandHash || adSetId !== marker.adSetId) {
        show(frame, {
          error:
            "These details do not match the original creation. Review every original field and parent.",
        });
        return;
      }
      frame.intent = { body: bodyText };
      frame.uncertain = true;
      show(frame, {
        hasBody: true,
        error:
          "Original details verified. Retry is a separate explicit action.",
      });
    });
  }
  function retire() {
    const frame = frameRef.current;
    if (
      !frame ||
      !current(frame) ||
      frame.busy ||
      frame.receipt ||
      !view.canRetire
    )
      return;
    if (!clearOwn(frame)) return;
    live.current.onStatus(
      "Stale creation request retired after current revision and missing-receipt checks. Submit a separate request deliberately.",
    );
  }
  return {
    view,
    create,
    retry,
    check,
    restore,
    retire,
    blocked: view.loading || view.busy || view.blocked || Boolean(view.marker),
    busy: view.busy,
  };
}
export function ChildCreateRecoveryPanel({
  recovery,
  onRestore,
  label,
  disabled,
}: {
  recovery: ReturnType<typeof useChildCreateRecovery>;
  onRestore: () => void;
  disabled: boolean;
  label: "ad set" | "ad";
}) {
  const { view } = recovery;
  if (view.loading)
    return <p role="status">Checking {label} creation recovery…</p>;
  if (!view.marker && !view.error && !view.warning) return null;
  return (
    <section aria-label={`${label} creation recovery`}>
      {view.warning && <p role="status">{view.warning}</p>}
      {view.error && <p role="alert">{view.error}</p>}
      {view.marker && (
        <>
          <p>
            Original {label} request at campaign revision{" "}
            {view.marker.expectedRevision}. New creation is blocked until this
            request is reviewed.
          </p>
          {view.hasBody && !view.receipt && (
            <button
              type="button"
              disabled={view.busy || disabled}
              onClick={() => void recovery.retry()}
            >
              Retry original {label} creation
            </button>
          )}
          <button
            type="button"
            disabled={view.busy || disabled}
            onClick={() => void recovery.check()}
          >
            Check original {label} creation
          </button>
          {!view.hasBody && !view.receipt && (
            <>
              <p>
                Re-enter the original details in the form. Verification uses the
                original revision and does not submit.
              </p>
              <button
                type="button"
                disabled={view.busy || disabled}
                onClick={onRestore}
              >
                Verify original {label} details
              </button>
            </>
          )}
          {view.canRetire && (
            <button
              type="button"
              disabled={view.busy || disabled}
              onClick={recovery.retire}
            >
              Retire stale {label} creation request
            </button>
          )}
        </>
      )}
    </section>
  );
}
