"use client";
import { useEffect, useRef, useState } from "react";
import {
  useWorkspace,
  useWorkspaceApi,
} from "@/modules/creative/client/workspace-client";
import {
  type TikTokCreatorReviewResponse,
  type TikTokDirectConsent,
  tiktokCreatorReviewResponseSchema,
} from "../application/tiktok-publication-contract";

type Choices = {
  privacy: "" | "PUBLIC_TO_EVERYONE";
  allowComment: boolean;
  allowDuet: boolean;
  allowStitch: boolean;
  commercialContent: boolean;
  brandOrganic: boolean;
  brandContent: boolean;
  musicUsageConfirmed: boolean;
  brandedContentTermsConfirmed: boolean;
};
const initial: Choices = {
  privacy: "",
  allowComment: false,
  allowDuet: false,
  allowStitch: false,
  commercialContent: false,
  brandOrganic: false,
  brandContent: false,
  musicUsageConfirmed: false,
  brandedContentTermsConfirmed: false,
};
/** Latest provider facts and explicit per-post consent. No provider response or
 * UI state grants dispatch authority; the server reloads the immutable receipt. */
export function TikTokDirectReview({
  accountId,
  accountRevision,
  durationMs,
  mediaKey,
  onChange,
}: {
  accountId: string;
  accountRevision: string | undefined;
  durationMs: number | null | undefined;
  mediaKey: string;
  onChange: (
    consent: TikTokDirectConsent | undefined,
    commercialDisclosures: readonly string[],
  ) => void;
}) {
  const workspace = useWorkspace(),
    api = useWorkspaceApi(),
    scope = `${workspace.status}:${workspace.actorId}:${workspace.id}:${workspace.generation}:${accountId}:${accountRevision}:${mediaKey}`,
    current = useRef(scope);
  current.current = scope;
  const [loaded, setLoaded] = useState<{
      scope: string;
      value: TikTokCreatorReviewResponse;
    } | null>(null),
    [choices, setChoices] = useState<Choices>(initial),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    key = useRef<{ scope: string; id: string } | null>(null);
  const receipt = loaded?.scope === scope ? loaded.value : null;
  useEffect(() => {
    setLoaded(null);
    setChoices(initial);
    setError("");
    setBusy(false);
    key.current = { scope, id: "" };
    onChange(undefined, []);
  }, [scope, onChange]);
  useEffect(() => {
    if (!receipt) return;
    const timer = setTimeout(
      () => {
        if (current.current !== scope) return;
        setChoices(initial);
        onChange(undefined, []);
        setError(
          "The creator details expired. Read the latest creator details again.",
        );
      },
      Math.max(0, Date.parse(receipt.expiresAt) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [receipt, scope, onChange]);
  function update(next: Partial<Choices>) {
    const value = { ...choices, ...next };
    if (next.commercialContent === false) {
      value.brandContent = false;
      value.brandOrganic = false;
      value.brandedContentTermsConfirmed = false;
    }
    setChoices(value);
    const valid =
      receipt &&
      Date.parse(receipt.expiresAt) > Date.now() &&
      value.privacy === "PUBLIC_TO_EVERYONE" &&
      value.musicUsageConfirmed &&
      (!value.commercialContent || value.brandOrganic || value.brandContent) &&
      (!value.brandContent || value.brandedContentTermsConfirmed);
    onChange(
      valid
        ? {
            creatorReceiptId: receipt.receiptId,
            creatorReceiptDigest: receipt.digest,
            privacyLevel: "PUBLIC_TO_EVERYONE",
            allowComment: value.allowComment,
            allowDuet: value.allowDuet,
            allowStitch: value.allowStitch,
            commercialContent: value.commercialContent,
            brandOrganic: value.brandOrganic,
            brandContent: value.brandContent,
            musicUsageConfirmed: true,
            brandedContentTermsConfirmed: value.brandedContentTermsConfirmed,
          }
        : undefined,
      [
        ...(value.brandContent ? ["brand_content"] : []),
        ...(value.brandOrganic ? ["brand_organic"] : []),
      ],
    );
  }
  async function load() {
    if (busy || !accountRevision || workspace.status !== "ready") return;
    const captured = scope;
    setBusy(true);
    setError("");
    setLoaded(null);
    setChoices(initial);
    onChange(undefined, []);
    try {
      if (key.current?.scope !== captured || !key.current.id)
        key.current = { scope: captured, id: crypto.randomUUID() };
      const response = tiktokCreatorReviewResponseSchema.parse(
        await api.request(
          `/api/publishing/workspaces/:workspaceId/accounts/${accountId}/tiktok-creator-review`,
          {
            method: "POST",
            body: JSON.stringify({
              requestKey: key.current.id,
              expectedAccountRevision: accountRevision,
            }),
          },
        ),
      );
      if (current.current !== captured || api.isCurrent?.() === false) return;
      if (
        response.accountId !== accountId ||
        response.accountRevision !== accountRevision
      )
        throw new Error(
          "The creator details belong to a changed account. Reload scheduling.",
        );
      setLoaded({ scope: captured, value: response });
      if (Date.parse(response.expiresAt) <= Date.now()) {
        key.current = null;
        throw new Error(
          "The creator details expired. Read the latest creator details again.",
        );
      }
      key.current = null;
    } catch (cause) {
      if (current.current === captured)
        setError(
          cause instanceof Error
            ? cause.message
            : "Creator details are unavailable.",
        );
    } finally {
      if (current.current === captured) setBusy(false);
    }
  }
  const durationUnavailable =
      !Number.isSafeInteger(durationMs) ||
      !durationMs ||
      (receipt && durationMs > receipt.creator.maxVideoPostDurationSec * 1000),
    publicUnavailable =
      receipt &&
      !receipt.creator.privacyLevelOptions.includes("PUBLIC_TO_EVERYONE");
  return (
    <section aria-label="TikTok direct consent">
      <button
        type="button"
        disabled={busy || !accountRevision}
        onClick={() => void load()}
      >
        {busy
          ? "Reading creator details…"
          : "Read latest TikTok creator details"}
      </button>
      {!accountRevision && (
        <p>Reload scheduling to read this account's current revision.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {receipt && (
        <>
          <p>
            Post to {receipt.creator.nickname} (@{receipt.creator.username}).
            Creator details expire at {receipt.expiresAt}.
          </p>
          {publicUnavailable && (
            <p role="alert">
              This creator currently cannot post publicly. Scheduling is
              unavailable.
            </p>
          )}
          {durationUnavailable && (
            <p role="alert">
              The selected video's approved duration is missing or exceeds this
              creator's {receipt.creator.maxVideoPostDurationSec}-second limit.
            </p>
          )}
          <fieldset
            disabled={Boolean(
              publicUnavailable ||
                durationUnavailable ||
                Date.parse(receipt.expiresAt) <= Date.now(),
            )}
          >
            <label>
              TikTok privacy
              <select
                aria-label="TikTok privacy"
                value={choices.privacy}
                onChange={(event) =>
                  update({ privacy: event.target.value as Choices["privacy"] })
                }
              >
                <option value="">Choose privacy</option>
                {!publicUnavailable && (
                  <option value="PUBLIC_TO_EVERYONE">Public · Everyone</option>
                )}
              </select>
            </label>
            {(
              [
                ["allowComment", "Allow comments", "commentDisabled"],
                ["allowDuet", "Allow Duet", "duetDisabled"],
                ["allowStitch", "Allow Stitch", "stitchDisabled"],
              ] as const
            ).map(([field, label, disabled]) => (
              <label key={field}>
                <input
                  type="checkbox"
                  checked={choices[field]}
                  disabled={receipt.creator[disabled]}
                  onChange={(event) =>
                    update({ [field]: event.target.checked })
                  }
                />
                {label}
                {receipt.creator[disabled] ? " (disabled by creator)" : ""}
              </label>
            ))}
            <label>
              <input
                type="checkbox"
                checked={choices.commercialContent}
                onChange={(event) =>
                  update({ commercialContent: event.target.checked })
                }
              />
              Disclose commercial content
            </label>
            {choices.commercialContent && (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={choices.brandOrganic}
                    onChange={(event) =>
                      update({ brandOrganic: event.target.checked })
                    }
                  />
                  Your brand · Promotional content
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={choices.brandContent}
                    onChange={(event) =>
                      update({ brandContent: event.target.checked })
                    }
                  />
                  Branded content · Paid partnership
                </label>
                {choices.brandContent && (
                  <label>
                    <input
                      type="checkbox"
                      checked={choices.brandedContentTermsConfirmed}
                      onChange={(event) =>
                        update({
                          brandedContentTermsConfirmed: event.target.checked,
                        })
                      }
                    />
                    I agree to TikTok's{" "}
                    <a
                      href="https://www.tiktok.com/legal/page/global/bc-policy/en"
                      target="_blank"
                      rel="noreferrer"
                    >
                      Branded Content Policy
                    </a>
                    .
                  </label>
                )}
              </>
            )}
            <label>
              <input
                type="checkbox"
                checked={choices.musicUsageConfirmed}
                onChange={(event) =>
                  update({ musicUsageConfirmed: event.target.checked })
                }
              />
              By posting, I agree to TikTok's{" "}
              <a
                href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en"
                target="_blank"
                rel="noreferrer"
              >
                Music Usage Confirmation
              </a>
              .
            </label>
          </fieldset>
        </>
      )}
    </section>
  );
}
