"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { Button, PageHeader } from "@/components/fastlane/ui";
import { ApiError } from "@/lib/client/api-fetch";
import type { CreativeWorkspaceApi } from "../client/workspace-scope";
import type { StaticTextComposition } from "../domain/static-text-draft";
import { canonicalCreationJson } from "../domain/variant-creation";
import { matchesSlideAcknowledgement } from "./slide-draft-acknowledgement";
import type { useSlideRecovery } from "./slide-refresh-recovery";
import { slideRequestProblem } from "./slideshow-draft-editor";
import {
  StaticTextEditor,
  StaticTextSupport,
  staticTextProblem,
  useStaticTextDiscovery,
} from "./static-text-editor";
import {
  type RejectedDefault,
  useDraftWritingLanguage,
} from "./use-draft-writing-language";

type Creative = {
  id: string;
  version: number;
  title: string;
  formatKey: string;
  modeKey: string;
  archivedAt?: string | null;
};
type Variant = { id: string; creativeId: string; inputHash: string };
export type StaticTextRecovery = {
  kind: "static-text";
  composition: StaticTextComposition;
  title: string;
  language: string;
  rejectedDefault?: RejectedDefault | null;
  creative: Creative | null;
  variant: Variant | null;
  savedSignature: string;
  uncertain: boolean;
};
type Recovery = ReturnType<typeof useSlideRecovery<StaticTextRecovery>>;
const parentShape = z.object({
  id: z.uuid(),
  version: z.number().int().positive(),
  title: z.string(),
  formatKey: z.literal("wall-of-text"),
  modeKey: z.literal("image"),
  archivedAt: z.string().nullable().optional(),
});
const base = "/api/workspaces/:workspaceId/creative";
export function StaticTextBuilder({
  api,
  recovery,
  restored,
  notify,
  onSaved,
  onLeave,
}: {
  api: CreativeWorkspaceApi;
  recovery: Recovery;
  restored?: StaticTextRecovery;
  notify: (message: string) => void;
  onSaved: () => void;
  onLeave: () => void;
}) {
  const alive = useRef(true),
    authority = useRef(recovery.authorized);
  authority.current = recovery.authorized;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const bound = useMemo(
    () => ({
      request: api.request,
      isCurrent: () =>
        alive.current && api.isCurrent?.() !== false && authority.current(),
    }),
    [api],
  );
  const [composition, setComposition] = useState<StaticTextComposition>(
    restored?.composition ?? { version: 1, text: "" },
  );
  const [title, setTitle] = useState(restored?.title ?? "Wall of Text draft");
  const [creative, setCreative] = useState<Creative | null>(
      restored?.creative ?? null,
    ),
    [variant, setVariant] = useState<Variant | null>(restored?.variant ?? null);
  const [savedSignature, setSavedSignature] = useState(
      restored?.savedSignature ?? "",
    ),
    [error, setError] = useState("");
  const [saving, setSaving] = useState(false),
    busy = useRef(false);
  const [uncertain, setUncertain] = useState(
    Boolean(restored?.uncertain || recovery.currentWrite()),
  );
  const [readState, setReadState] = useState(
      restored?.creative ? "checking" : "ready",
    ),
    [readRetry, setReadRetry] = useState(0);
  const [leave, setLeave] = useState(false);
  const [readback, setReadback] = useState<
      "idle" | "loading" | "ready" | "error"
    >("idle"),
    [reviewed, setReviewed] = useState(false);
  const reviewedWrite = useRef<ReturnType<Recovery["currentWrite"]>>(undefined);
  const discovery = useStaticTextDiscovery(bound, "static-builder", true),
    language = useDraftWritingLanguage(bound, true, restored);
  const signature = canonicalCreationJson({
    title: title.trim(),
    composition,
    language: language.choice,
  });
  const snapshot = (
    next: Partial<StaticTextRecovery> = {},
  ): StaticTextRecovery => ({
    kind: "static-text",
    composition,
    title,
    language: language.choice,
    rejectedDefault: language.rejectedDefault(),
    creative,
    variant,
    savedSignature,
    uncertain,
    ...next,
  });
  useEffect(() => {
    if (readState !== "denied") recovery.put(snapshot());
  });
  useEffect(() => {
    if (savedSignature === signature) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (bound.isCurrent()) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [signature, savedSignature, bound]);
  const recoveryRef = useRef(recovery);
  recoveryRef.current = recovery;
  // biome-ignore lint/correctness/useExhaustiveDependencies: explicit retry repeats a captured immutable checkpoint; current API and authority fence every result.
  useEffect(() => {
    if (!restored?.creative) return;
    let valid = true;
    setReadState("checking");
    const parent = restored.creative;
    const savedVariant = restored.variant;
    void Promise.all([
      bound.request<{ creative: Creative }>(`${base}/creatives/${parent.id}`, {
        cache: "no-store",
      }),
      bound.request<{ variants: Array<Variant & { lifecycle: string }> }>(
        `${base}/creatives/${parent.id}/variants`,
        { cache: "no-store" },
      ),
    ])
      .then(([detail, list]) => {
        if (!valid || !bound.isCurrent()) return;
        if (
          detail.creative.id !== parent.id ||
          detail.creative.version !== parent.version ||
          detail.creative.archivedAt ||
          detail.creative.formatKey !== "wall-of-text" ||
          detail.creative.modeKey !== "image" ||
          (savedVariant &&
            !list.variants.some(
              (row) =>
                row.id === savedVariant.id &&
                row.creativeId === parent.id &&
                row.inputHash === savedVariant.inputHash &&
                row.lifecycle !== "archived",
            ))
        )
          throw Error("changed");
        setReadState("ready");
      })
      .catch((cause: unknown) => {
        if (
          cause instanceof ApiError &&
          [401, 403, 404].includes(cause.status)
        ) {
          recoveryRef.current.retireDenied();
          if (valid && bound.isCurrent()) setReadState("denied");
        } else if (valid && bound.isCurrent()) setReadState("blocked");
      });
    return () => {
      valid = false;
    };
  }, [restored, bound, readRetry]);
  const held = recovery.currentWrite();
  const locked = saving || Boolean(held?.busy) || leave;
  async function inspectOutcome() {
    const write = recovery.currentWrite();
    if (
      !bound.isCurrent() ||
      busy.current ||
      write?.busy ||
      readback === "loading"
    )
      return;
    setReadback("loading");
    setReviewed(false);
    reviewedWrite.current = undefined;
    try {
      if (creative) {
        const [detail, list] = await Promise.all([
          bound.request<{ creative: Creative }>(
            `${base}/creatives/${creative.id}`,
            { cache: "no-store" },
          ),
          bound.request<{ variants: unknown[] }>(
            `${base}/creatives/${creative.id}/variants`,
            { cache: "no-store" },
          ),
        ]);
        if (
          detail.creative.id !== creative.id ||
          detail.creative.archivedAt ||
          detail.creative.formatKey !== "wall-of-text" ||
          detail.creative.modeKey !== "image" ||
          !Array.isArray(list.variants)
        )
          throw Error("unverified");
      } else {
        const list = await bound.request<{ creatives: unknown[] }>(
          `${base}/creatives?limit=25`,
          { cache: "no-store" },
        );
        if (!Array.isArray(list.creatives)) throw Error("unverified");
      }
      if (
        !bound.isCurrent() ||
        recovery.currentWrite() !== write ||
        write?.busy
      )
        return;
      reviewedWrite.current = write;
      setReadback("ready");
    } catch {
      if (bound.isCurrent()) {
        setReadback("error");
        reviewedWrite.current = undefined;
      }
    }
  }
  async function save() {
    if (
      !bound.isCurrent() ||
      leave ||
      busy.current ||
      recovery.hasInitialWrite() ||
      uncertain ||
      readState !== "ready" ||
      !discovery.supported ||
      discovery.loading ||
      !language.ready
    )
      return;
    const issue = staticTextProblem(composition);
    if (issue) {
      setError(issue);
      return;
    }
    if (!title.trim()) return;
    const command = {
      input: {
        formatKey: "wall-of-text",
        modeKey: "image",
        staticTextComposition: composition,
        media: [],
        sets: [],
      },
      ...language.payload,
    };
    const bytes = slideRequestProblem(command);
    if (bytes) {
      setError(bytes);
      return;
    }
    if (!recovery.put(snapshot())) {
      setError("Page recovery is unavailable. No request was sent.");
      return;
    }
    const transport = recovery.hold("initial");
    if (!transport.admitted) {
      setError("Resolve the earlier draft request before saving again.");
      return;
    }
    busy.current = true;
    setSaving(true);
    setError("");
    setReadback("idle");
    setReviewed(false);
    reviewedWrite.current = undefined;
    let parent = creative,
      sent = false,
      acknowledged = false;
    if (parent) transport.parentKnown(parent.id);
    try {
      if (!parent) {
        const result = await bound.request<{ creative: Creative }>(
          `${base}/creatives`,
          {
            method: "POST",
            body: JSON.stringify({
              title: title.trim(),
              formatKey: "wall-of-text",
              modeKey: "image",
              origin: { source: "studio" },
            }),
          },
        );
        if (!bound.isCurrent()) return;
        parent = result.creative;
        if (!parentShape.safeParse(parent).success || parent?.archivedAt)
          throw Error("unconfirmed parent");
        transport.parentKnown(parent.id);
        setCreative(parent);
        recovery.put(snapshot({ creative: parent }));
      }
      if (!bound.isCurrent()) return;
      sent = true;
      transport.variantSent();
      const result = await bound.request<{ variant: Variant }>(
        `${base}/creatives/${parent.id}/variants`,
        { method: "POST", body: JSON.stringify(command) },
      );
      if (!bound.isCurrent()) return;
      if (
        !(await matchesSlideAcknowledgement(result.variant, parent.id, command))
      )
        throw Error("unconfirmed variant");
      if (!bound.isCurrent()) return;
      setVariant(result.variant);
      setSavedSignature(signature);
      recovery.put(
        snapshot({
          creative: parent,
          variant: result.variant,
          savedSignature: signature,
          uncertain: false,
        }),
      );
      recovery.acknowledge();
      acknowledged = true;
      notify("Static text draft saved. No image was rendered.");
      onSaved();
    } catch (cause) {
      if (!bound.isCurrent() || acknowledged) return;
      if (
        cause instanceof ApiError &&
        cause.status >= 400 &&
        cause.status < 500 &&
        cause.status !== 408
      ) {
        recovery.acknowledge();
        if (
          cause.status === 409 &&
          cause.message === "Workspace writing language changed."
        ) {
          language.rejectDefault();
          setError(
            "Workspace writing language changed. Reload and review it, or choose an explicit override.",
          );
        } else
          setError(
            "The static draft could not be saved. Review the current workspace and try again.",
          );
      } else if (sent || !parent) {
        setUncertain(true);
        setError(
          "The draft outcome could not be confirmed. Your text is preserved. Review saved drafts in the Library before making another copy.",
        );
      } else
        setError(
          "The parent draft was saved, but no text variant was sent. Retry when the workspace is available.",
        );
    } finally {
      transport.finish();
      busy.current = false;
      if (bound.isCurrent()) setSaving(false);
    }
  }
  if (readState === "denied" || recovery.denied)
    return (
      <p role="alert">
        Access to this draft is unavailable. Private page recovery was cleared.
      </p>
    );
  return (
    <>
      <PageHeader title="Wall of Text" />
      {restored && (
        <p role="status">
          Recovered static draft from this page session. Nothing was submitted
          automatically.
        </p>
      )}
      {recovery.unavailable && (
        <p role="alert">
          Earlier local text could not be restored safely. Review the Library
          before creating another draft.
        </p>
      )}
      {readState !== "ready" && (
        <p role="alert">
          {readState === "checking"
            ? "Checking the saved parent before restoring authoring."
            : "The saved parent changed or could not be checked. Text is preserved; saving stays blocked."}
        </p>
      )}
      {readState === "blocked" && (
        <Button onClick={() => setReadRetry((value) => value + 1)}>
          Retry static parent readback
        </Button>
      )}
      {(held || uncertain) && (
        <p role="alert">
          An earlier draft request may still complete. Another save is blocked;
          inspect the Library.
        </p>
      )}
      <Button href="/studio/library">Review saved drafts in Library</Button>
      {(held || uncertain) && (
        <>
          <Button
            disabled={locked || readback === "loading"}
            onClick={() => void inspectOutcome()}
          >
            Read current static draft outcome
          </Button>
          {readback === "error" && (
            <p role="alert">
              The current saved drafts could not be read. Your text and
              unresolved request are retained; retry the read.
            </p>
          )}
          {readback === "ready" && (
            <>
              <p>
                This read cannot prove whether the earlier unkeyed save
                committed. Review the saved drafts in the Library before
                deliberately making a separate copy. Your current edits have
                been retained.
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={reviewed}
                  onChange={(event) => setReviewed(event.target.checked)}
                />
                I reviewed saved drafts and understand a separate copy may
                duplicate the earlier save
              </label>
              <Button
                disabled={!reviewed || locked}
                onClick={() => {
                  const write = recovery.currentWrite();
                  if (
                    !bound.isCurrent() ||
                    busy.current ||
                    write?.busy ||
                    readback !== "ready" ||
                    !reviewed ||
                    reviewedWrite.current !== write
                  )
                    return;
                  recovery.acknowledge();
                  setUncertain(false);
                  setReadback("idle");
                  setReviewed(false);
                  setError(
                    "Earlier outcome remains unknown. Current edits are retained for a deliberate separate copy.",
                  );
                }}
              >
                Start reviewed separate static copy
              </Button>
            </>
          )}
        </>
      )}
      <label>
        Draft title
        <input
          value={title}
          maxLength={200}
          disabled={locked || Boolean(creative)}
          onChange={(event) => {
            if (!busy.current && !recovery.currentWrite()?.busy)
              setTitle(event.target.value);
          }}
        />
      </label>
      {creative && <p>Saved parent {creative.id}. Rename it in the Library.</p>}
      <StaticTextSupport
        {...discovery}
        disabled={locked}
        onRetry={() => {
          if (!locked) void discovery.load();
        }}
      />
      <StaticTextEditor
        value={composition}
        disabled={locked || readState !== "ready" || !discovery.supported}
        onChange={(next) => {
          if (
            !busy.current &&
            !recovery.currentWrite()?.busy &&
            discovery.supported &&
            readState === "ready"
          )
            setComposition(next);
        }}
      />
      <label>
        Static draft language
        <select
          value={language.choice}
          disabled={locked}
          onChange={(event) => {
            if (!busy.current && !recovery.currentWrite()?.busy)
              language.choose(event.target.value);
          }}
        >
          <option value="workspace">Use workspace default</option>
          <option value="en">English</option>
          <option value="es">Spanish</option>
          <option value="fr">French</option>
          <option value="de">German</option>
        </select>
      </label>
      {language.error && <p role="alert">{language.error}</p>}
      {language.preference && (
        <p>Workspace default {language.preference.name}</p>
      )}
      {(language.error || language.review === "reload") && (
        <Button disabled={locked || language.loading} onClick={language.reload}>
          Reload writing language
        </Button>
      )}
      {language.choice === "workspace" && language.review === "confirm" && (
        <Button
          disabled={
            locked ||
            language.loading ||
            !language.preference?.language ||
            Boolean(language.error)
          }
          onClick={language.confirm}
        >
          Use reviewed current writing language
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
      <Button
        disabled={
          locked ||
          Boolean(held) ||
          uncertain ||
          readState !== "ready" ||
          !discovery.supported ||
          discovery.loading ||
          !language.ready ||
          !title.trim() ||
          Boolean(staticTextProblem(composition))
        }
        onClick={() => void save()}
      >
        {saving ? "Saving static text draft…" : "Save static text draft"}
      </Button>
      <Button disabled={locked || Boolean(held)} onClick={() => setLeave(true)}>
        Return to legacy prompt draft
      </Button>
      {leave && (
        <div role="dialog" aria-label="Leave static text draft">
          <p>
            Discard local static text edits and return to a separate legacy
            prompt draft? Saved variants stay unchanged.
          </p>
          <Button onClick={() => setLeave(false)}>
            Keep static text draft
          </Button>
          <Button
            onClick={() => {
              if (!bound.isCurrent() || busy.current || recovery.currentWrite())
                return;
              recovery.clear();
              onLeave();
            }}
          >
            Discard local static text draft
          </Button>
        </div>
      )}
    </>
  );
}
