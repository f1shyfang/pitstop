"use client";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { ApiError, useWorkspaceApi } from "@/lib/client/api-fetch";

const instant = z.iso.datetime({ offset: true }).nullable();
const setFields = z.object({
  name: z.string().min(1).max(120),
  targeting: z.record(z.string(), z.unknown()),
  placements: z.record(z.string(), z.unknown()),
  startsAt: instant,
  endsAt: instant,
});
const adFields = z.object({
  name: z.string().min(1).max(120),
  creativeReference: z.uuid().nullable(),
  creativeVersion: z.string().min(1).max(128).nullable(),
  pageId: z.string().max(128).nullable(),
  message: z.string().max(10000).nullable(),
  destinationUrl: z.string().max(2048).nullable(),
});
const setRow = setFields.extend({
  id: z.uuid(),
  campaignId: z.uuid(),
  archivedAt: instant,
});
const adRow = adFields.extend({
  id: z.uuid(),
  campaignId: z.uuid(),
  adSetId: z.uuid(),
  archivedAt: instant,
});
const hierarchy = z.object({
  id: z.uuid(),
  revision: z.number().int().positive().safe(),
  lifecycle: z.string(),
  cancellationState: z.string(),
  adSets: z.array(z.unknown()),
});
type Body = z.infer<typeof setFields> | z.infer<typeof adFields>;
type Snapshot = { revision: number; body: Body; editable: boolean };
type Draft = { name: string; message: string; destinationUrl: string };
type Image = { id: string; version: string };
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
}
function values(body: Body): Draft {
  return {
    name: body.name,
    message: "message" in body ? (body.message ?? "") : "",
    destinationUrl: "destinationUrl" in body ? (body.destinationUrl ?? "") : "",
  };
}

/** A known local identity is edited through the existing full-replacement CAS.
 * Readback never establishes ownership of a lost command or dispatches another. */
export function SavedAdDraftEditor({
  scopeKey,
  owner,
  disabled,
  campaign,
  adSetId,
  targetId,
  kind,
  name,
  archived,
  images,
  imagesLoading,
  onReloadImages,
  readCurrent,
  onSaved,
}: {
  scopeKey: string;
  owner: boolean;
  disabled: boolean;
  campaign: {
    id: string;
    revision: number;
    lifecycle: string;
    cancellationState?: string;
  };
  adSetId: string;
  targetId: string;
  kind: "ad set" | "ad";
  name: string;
  archived: boolean;
  images: readonly Image[];
  imagesLoading: boolean;
  onReloadImages: () => void;
  readCurrent: (minimumRevision: number) => Promise<unknown>;
  onSaved: () => Promise<unknown>;
}) {
  const { request } = useWorkspaceApi();
  const live = useRef(true),
    ticket = useRef(0),
    busyRef = useRef(false);
  const props = useRef({ scopeKey, owner, campaign, disabled });
  props.current = { scopeKey, owner, campaign, disabled };
  const [mode, setMode] = useState<
      "closed" | "reading" | "editing" | "saving" | "review"
    >("closed"),
    [base, setBase] = useState<Snapshot | null>(null),
    [review, setReview] = useState<Snapshot | null>(null),
    [draft, setDraft] = useState<Draft>({
      name: "",
      message: "",
      destinationUrl: "",
    }),
    [replacement, setReplacement] = useState<Image | null>(null),
    [error, setError] = useState(""),
    [imageError, setImageError] = useState(false),
    [outcome, setOutcome] = useState<
      "none" | "uncertain" | "refused" | "acknowledged"
    >("none");
  const dirty = useRef(new Set<keyof Draft>()),
    minimum = useRef(campaign.revision);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      ticket.current++;
    };
  }, []);
  const editable =
    owner &&
    campaign.lifecycle === "draft" &&
    campaign.cancellationState === "none" &&
    !archived;
  const isAd = kind === "ad",
    label = isAd ? "ad" : "ad set";
  function target(data: unknown): Snapshot {
    const current = hierarchy.parse(data);
    if (current.id !== campaign.id || current.revision < minimum.current)
      throw Error("Current draft could not be verified. Reload it again.");
    const raw = current.adSets.find(
      (item) =>
        item && typeof item === "object" && "id" in item && item.id === adSetId,
    );
    const set = setRow.parse(raw);
    if (set.campaignId !== campaign.id)
      throw Error("Current ad set does not match this campaign.");
    let body: Body;
    let targetArchived = set.archivedAt !== null;
    if (isAd) {
      if (
        !raw ||
        typeof raw !== "object" ||
        !("ads" in raw) ||
        !Array.isArray(raw.ads)
      )
        throw Error("Saved ad fields are unavailable.");
      const found = adRow.parse(
        raw.ads.find(
          (item) =>
            item &&
            typeof item === "object" &&
            "id" in item &&
            item.id === targetId,
        ),
      );
      if (found.campaignId !== campaign.id || found.adSetId !== adSetId)
        throw Error("Current ad does not match this hierarchy.");
      if (
        (found.creativeReference === null) !==
        (found.creativeVersion === null)
      )
        throw Error(
          "The saved image reference is incomplete. Reload current draft.",
        );
      body = adFields.parse(found);
      targetArchived ||= found.archivedAt !== null;
    } else {
      if (set.id !== targetId)
        throw Error("Current ad set does not match this target.");
      body = setFields.parse(set);
    }
    return {
      revision: current.revision,
      body,
      editable:
        current.lifecycle === "draft" &&
        current.cancellationState === "none" &&
        !targetArchived,
    };
  }
  async function read(initial = false) {
    if (busyRef.current || !owner) return;
    const captured = scopeKey,
      n = ++ticket.current;
    busyRef.current = true;
    setMode("reading");
    setError("");
    setReview(null);
    const valid = () =>
      live.current &&
      props.current.scopeKey === captured &&
      ticket.current === n;
    minimum.current = Math.max(
      minimum.current,
      props.current.campaign.revision,
    );
    try {
      const next = target(await readCurrent(minimum.current));
      if (!valid()) return;
      minimum.current = Math.max(minimum.current, next.revision);
      if (initial && !base) {
        setBase(next);
        setDraft(values(next.body));
        dirty.current.clear();
        setReplacement(null);
        setOutcome("none");
        setMode("editing");
      } else {
        setReview(next);
        setMode("review");
      }
    } catch (cause) {
      if (valid()) {
        setError(
          cause instanceof z.ZodError
            ? "Saved draft fields are unavailable. Reload current draft."
            : cause instanceof Error
              ? cause.message
              : "Current draft could not be loaded.",
        );
        setMode("review");
      }
    } finally {
      if (valid()) busyRef.current = false;
    }
  }
  function edit(field: keyof Draft, value: string) {
    dirty.current.add(field);
    setDraft((previous) => ({ ...previous, [field]: value }));
  }
  const stale = !!base && campaign.revision > base.revision;
  const replacementUnavailable =
    !!replacement &&
    !images.some(
      (image) =>
        image.id === replacement.id && image.version === replacement.version,
    );
  async function save() {
    if (
      !editable ||
      disabled ||
      busyRef.current ||
      mode !== "editing" ||
      !base ||
      !base.editable ||
      stale ||
      replacementUnavailable ||
      !draft.name.trim()
    )
      return;
    if (isAd && draft.destinationUrl.trim()) {
      try {
        if (new URL(draft.destinationUrl.trim()).protocol !== "https:")
          throw Error();
      } catch {
        setError("Use an HTTPS destination URL.");
        return;
      }
    }
    const submitted: Body = isAd
      ? ({
          ...base.body,
          name: draft.name.trim(),
          message: dirty.current.has("message")
            ? draft.message || null
            : (base.body as z.infer<typeof adFields>).message,
          destinationUrl: dirty.current.has("destinationUrl")
            ? draft.destinationUrl.trim() || null
            : (base.body as z.infer<typeof adFields>).destinationUrl,
          ...(replacement
            ? {
                creativeReference: replacement.id,
                creativeVersion: replacement.version,
              }
            : {}),
        } as z.infer<typeof adFields>)
      : { ...base.body, name: draft.name.trim() };
    const captured = scopeKey,
      n = ++ticket.current;
    busyRef.current = true;
    setMode("saving");
    setError("");
    setImageError(false);
    setOutcome("none");
    setReview(null);
    const valid = () =>
      live.current &&
      props.current.scopeKey === captured &&
      ticket.current === n;
    try {
      const response = await request<unknown>(
        `/api/advertising/:workspaceId/campaigns/${encodeURIComponent(campaign.id)}/ad-sets/${encodeURIComponent(adSetId)}${isAd ? `/ads/${encodeURIComponent(targetId)}` : ""}`,
        {
          method: "PUT",
          body: JSON.stringify({
            expectedRevision: base.revision,
            [isAd ? "ad" : "adSet"]: submitted,
          }),
        },
      );
      if (!valid()) return;
      const checked = isAd
        ? adRow.safeParse(response)
        : setRow.safeParse(response);
      if (
        !checked.success ||
        checked.data.id !== targetId ||
        checked.data.campaignId !== campaign.id ||
        checked.data.archivedAt !== null ||
        (isAd &&
          !("adSetId" in checked.data && checked.data.adSetId === adSetId)) ||
        canonical(
          isAd ? adFields.parse(checked.data) : setFields.parse(checked.data),
        ) !== canonical(submitted)
      )
        throw Error(
          "Save response could not be verified. Reload current draft.",
        );
      setOutcome("acknowledged");
      minimum.current = Math.max(minimum.current, base.revision + 1);
      try {
        const next = target(await readCurrent(minimum.current));
        if (valid()) {
          minimum.current = Math.max(minimum.current, next.revision);
          setReview(next);
        }
      } catch {
        if (valid())
          setError(
            "Save response received. Current draft could not be read. Reload current draft.",
          );
      }
      if (valid()) {
        setMode("review");
        void onSaved().catch(() => {
          if (valid())
            setError(
              "Current draft read, but campaign list could not be refreshed.",
            );
        });
      }
    } catch (cause) {
      if (valid()) {
        const refused =
          cause instanceof ApiError &&
          cause.status >= 400 &&
          cause.status < 500 &&
          cause.status !== 408;
        setOutcome(refused ? "refused" : "uncertain");
        setImageError(
          cause instanceof ApiError && !!cause.fields?.creativeReference,
        );
        setError(
          cause instanceof Error
            ? cause.message
            : "Save outcome is uncertain. Reload current draft.",
        );
        setMode(
          refused &&
            cause instanceof ApiError &&
            [400, 422].includes(cause.status)
            ? "editing"
            : "review",
        );
      }
    } finally {
      if (valid()) busyRef.current = false;
    }
  }
  if (mode === "closed")
    return editable ? (
      <button type="button" disabled={disabled} onClick={() => void read(true)}>
        Edit {label} {name}
      </button>
    ) : null;
  return (
    <section
      aria-label={`Edit saved ${label} ${targetId}`}
      className="section-space"
    >
      <p>
        {campaign.id} · {label} {targetId} ·{" "}
        {base
          ? `Captured campaign revision ${base.revision}`
          : "Reading saved fields"}
      </p>
      {error && <p role="alert">{error}</p>}
      {outcome === "uncertain" && (
        <p>
          The earlier save outcome is uncertain. Current fields cannot identify
          which command changed them. Read and review before another save.
        </p>
      )}
      {outcome === "acknowledged" && (
        <p>Save response received. Review current saved fields.</p>
      )}
      {outcome === "refused" && (
        <p>The save was refused. Your staged edits remain.</p>
      )}
      {(!editable || (base && !base.editable)) && (
        <p>
          This hierarchy is read-only. Current owner and an unarchived,
          uncancelled draft are required to edit.
        </p>
      )}
      {base && (
        <>
          <label>
            {isAd ? "Saved ad name" : "Saved ad set name"}
            <input
              maxLength={120}
              value={draft.name}
              onChange={(event) => edit("name", event.target.value)}
              disabled={!editable}
            />
          </label>
          {isAd && "creativeReference" in base.body ? (
            <>
              <label>
                Saved ad message
                <textarea
                  maxLength={10000}
                  value={draft.message}
                  onChange={(event) => edit("message", event.target.value)}
                  disabled={!editable}
                />
              </label>
              <label>
                Saved destination URL
                <input
                  maxLength={2048}
                  value={draft.destinationUrl}
                  onChange={(event) =>
                    edit("destinationUrl", event.target.value)
                  }
                  disabled={!editable}
                />
              </label>
              <p>
                Saved page {base.body.pageId ?? "None"}. Image{" "}
                {base.body.creativeReference ?? "None"} · version{" "}
                {base.body.creativeVersion ?? "None"}.
              </p>
              {imageError && (
                <p>
                  The saved image is unavailable or changed. Refresh images and
                  choose an exact version.
                </p>
              )}
              <label>
                Replacement saved ad image
                <select
                  value={
                    replacement
                      ? JSON.stringify([replacement.id, replacement.version])
                      : ""
                  }
                  disabled={!editable || imagesLoading}
                  onChange={(event) => {
                    const value = event.target.value;
                    setReplacement(
                      value
                        ? (() => {
                            const [id, version] = JSON.parse(value) as [
                              string,
                              string,
                            ];
                            return { id, version };
                          })()
                        : null,
                    );
                  }}
                >
                  <option value="">Keep the exact saved image</option>
                  {replacementUnavailable && replacement && (
                    <option
                      disabled
                      value={JSON.stringify([
                        replacement.id,
                        replacement.version,
                      ])}
                    >
                      Selected image version unavailable
                    </option>
                  )}
                  {images.map((image) => (
                    <option
                      key={`${image.id}:${image.version}`}
                      value={JSON.stringify([image.id, image.version])}
                    >
                      {image.id.slice(0, 8)} · version {image.version}
                    </option>
                  ))}
                </select>
              </label>
              {replacementUnavailable && (
                <p>
                  Selected image version changed. Choose an available version
                  explicitly.
                </p>
              )}
              <button
                type="button"
                disabled={imagesLoading}
                onClick={onReloadImages}
              >
                Refresh edit images
              </button>
            </>
          ) : (
            "targeting" in base.body && (
              <details>
                <summary>Saved targeting, placements and dates</summary>
                <pre>
                  {JSON.stringify(
                    {
                      targeting: base.body.targeting,
                      placements: base.body.placements,
                      startsAt: base.body.startsAt,
                      endsAt: base.body.endsAt,
                    },
                    null,
                    2,
                  )}
                </pre>
              </details>
            )
          )}
          {stale && (
            <p>
              Campaign revision changed. Reload current draft and review before
              saving.
            </p>
          )}
          <button
            type="button"
            disabled={
              disabled ||
              !editable ||
              !base.editable ||
              mode !== "editing" ||
              stale ||
              replacementUnavailable ||
              !draft.name.trim()
            }
            onClick={() => void save()}
          >
            Save {label} changes
          </button>
        </>
      )}
      <button
        type="button"
        disabled={mode === "saving" || mode === "reading"}
        onClick={() => void read()}
      >
        Reload current draft
      </button>
      {review && (
        <section aria-label="Current saved draft">
          <p>
            Current campaign revision {review.revision} ·{" "}
            {review.editable ? "Editable draft" : "Read-only hierarchy"}
          </p>
          <pre>{JSON.stringify(review.body, null, 2)}</pre>
          <button
            type="button"
            disabled={
              disabled ||
              !editable ||
              !review.editable ||
              review.revision < campaign.revision ||
              mode === "saving" ||
              mode === "reading"
            }
            onClick={() => {
              if (
                !live.current ||
                !props.current.owner ||
                review.revision < props.current.campaign.revision
              )
                return;
              setBase(review);
              setDraft((previous) => {
                const current = values(review.body);
                return Object.fromEntries(
                  Object.entries(current).map(([key, value]) => [
                    key,
                    dirty.current.has(key as keyof Draft)
                      ? previous[key as keyof Draft]
                      : value,
                  ]),
                ) as Draft;
              });
              setReview(null);
              setMode("editing");
            }}
          >
            Keep staged edits and use this revision
          </button>
        </section>
      )}
      <button
        type="button"
        disabled={mode === "saving" || mode === "reading"}
        onClick={() => {
          ticket.current++;
          setMode("closed");
          setBase(null);
          setReview(null);
          dirty.current.clear();
          setReplacement(null);
          setError("");
          setOutcome("none");
        }}
      >
        Cancel {label} edits
      </button>
    </section>
  );
}
