"use client";

import { useAuth } from "@clerk/nextjs";
import Image from "next/image";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { z } from "zod";
import { formats } from "@/components/fastlane/data";
import { Button } from "@/components/fastlane/ui";
import { ApiError } from "@/lib/client/api-fetch";
import {
  type CreativeWorkspaceApi,
  useWorkspace,
  workspaceScopeKey,
} from "../client/workspace-client";
import { draftMediaType } from "../domain/format-input";
import {
  type DraftWritingLanguage,
  optionLanguage,
  type WritingLanguage,
  writingLanguageSchema,
} from "../domain/writing-language";

const base = "/api/workspaces/:workspaceId/creative";
const reference = z.strictObject({
  assetId: z.uuid(),
  version: z.number().int().positive(),
});
const savedInput = z.strictObject({
  formatKey: z.string(),
  modeKey: z.string(),
  prompt: z.string().max(10_000),
  options: z
    .strictObject({
      aspectRatio: z.enum(["9:16", "1:1", "16:9"]).optional(),
      durationSeconds: z
        .union([z.literal(15), z.literal(30), z.literal(60)])
        .optional(),
      language: writingLanguageSchema.optional(),
      captionStyle: z
        .enum(["Classic", "Outline", "Yellow Pop", "Off"])
        .optional(),
      mentionBrand: z.boolean().optional(),
      seed: z.number().int().min(0).max(2_147_483_647).optional(),
    })
    .optional(),
  media: z.array(reference).max(10).optional(),
  sets: z
    .array(
      z.strictObject({
        setId: z.uuid(),
        version: z.number().int().positive(),
        members: z.array(reference).min(1).max(100),
      }),
    )
    .max(10)
    .optional(),
});
type Input = z.infer<typeof savedInput>;
type SavedCreative = {
  id: string;
  title: string;
  formatKey: string;
  modeKey: string;
  archivedAt?: string | null;
};
type SavedVariant = {
  id: string;
  parentVariantId?: string | null;
  creativeId: string;
  lifecycle: string;
  draftInput: Record<string, unknown>;
  writingLanguage?: DraftWritingLanguage;
  script: { language: string; body: Record<string, unknown> } | null;
};
type Parsed = {
  input: Input;
  script?: string;
  language?: WritingLanguage;
};

/** Only the original catalog shell and exact supported saved fields can be resumed. */
export function parseSavedVariantInput(
  creative: SavedCreative,
  variant: SavedVariant,
): Parsed | null {
  const parsed = savedInput.safeParse(variant.draftInput);
  if (
    !parsed.success ||
    creative.formatKey === "custom" ||
    variant.creativeId !== creative.id
  )
    return null;
  const input = parsed.data;
  if (
    !formats.some(
      (format) => format.slug.split("?")[0] === creative.formatKey,
    ) ||
    input.formatKey !== creative.formatKey ||
    input.modeKey !== creative.modeKey
  )
    return null;
  const mode =
    creative.formatKey === "ai"
      ? ["ai:image", "ai:video"]
      : [
          creative.formatKey === "slideshow"
            ? "slideshow"
            : creative.formatKey === "wall-of-text"
              ? "image"
              : "video",
        ];
  if (!mode.includes(input.modeKey)) return null;
  const options = Object.keys(input.options ?? {});
  if (
    options.some((key) =>
      input.modeKey === "ai:image"
        ? !["aspectRatio", "seed"].includes(key)
        : (["aspectRatio", "seed"].includes(key) &&
            input.modeKey !== "ai:video") ||
          (key === "durationSeconds" && input.modeKey === "slideshow"),
    )
  )
    return null;
  const refs = [
    ...(input.media ?? []),
    ...(input.sets ?? []).flatMap((set) => set.members),
  ];
  if (
    new Set(refs.map((ref) => ref.assetId.toLowerCase())).size !==
      refs.length ||
    new Set((input.sets ?? []).map((set) => set.setId.toLowerCase())).size !==
      (input.sets ?? []).length
  )
    return null;
  if (!variant.script) return { input };
  const language = writingLanguageSchema.safeParse(variant.script.language);
  if (
    !language.success ||
    Object.keys(variant.script.body).some((key) => key !== "text") ||
    typeof variant.script.body.text !== "string" ||
    variant.script.body.text.length > 10_000
  )
    return null;
  return { input, script: variant.script.body.text, language: language.data };
}

/** A missing language inherits the workspace default. Conflicting old fields
 * need an explicit choice before creating a new child. */
function revisionLanguage(
  parsed: Parsed | null,
  recorded?: DraftWritingLanguage,
) {
  if (!parsed || parsed.input.modeKey === "ai:image") return parsed?.language;
  const languages = new Set(
    [
      parsed.language,
      parsed.input.options?.language,
      recorded?.language,
    ].filter((item): item is WritingLanguage => item !== undefined),
  );
  if (languages.size > 1) return null;
  return languages.values().next().value;
}

type ResumeDraft = {
  defaultRejected?: boolean;
  language: WritingLanguage | undefined | null;
  editing: boolean;
  prompt: string;
  script: string;
  options: Record<string, unknown> | undefined;
};
type ChildWrite = {
  creativeId: string;
  parentId: string;
  identity: string;
  submitted: Parsed;
  resetDraft: ResumeDraft;
  pending: boolean;
  readAfter: number;
  message?: string;
  childId?: string;
  readback?: {
    ticket: number;
    candidates: Array<{ id: string; ordinal: number }>;
  };
};
type MissingReceipt = { creativeId: string; childId: string };
function stableInput(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableInput).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableInput(item)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
function matchesSubmitted(row: SavedVariant, write: ChildWrite) {
  return (
    row.parentVariantId === write.parentId &&
    stableInput(row.draftInput) === stableInput(write.submitted.input) &&
    (!write.submitted.language ||
      (row.writingLanguage?.language ??
        row.script?.language ??
        optionLanguage(row.draftInput)) === write.submitted.language) &&
    (row.script?.body.text ?? "") === (write.submitted.script?.trim() ?? "") &&
    (!write.submitted.script?.trim() ||
      row.script?.language === write.submitted.language)
  );
}

/** One workspace/session owns receipts and drafts even when its drawer closes. */
export class SavedVariantSession {
  readonly writes = new Map<string, ChildWrite>();
  readonly drafts = new Map<string, ResumeDraft>();
  readonly missing = new Map<string, MissingReceipt[]>();
  private reads = 0;
  private version = 0;
  private listeners = new Set<() => void>();
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.version;
  private publish() {
    this.version++;
    for (const listener of this.listeners) listener();
  }
  readStarted() {
    return ++this.reads;
  }
  readCompleted(creativeId: string, ticket: number, variants: SavedVariant[]) {
    let changed = false;
    const observed = new Set(
      variants
        .filter((row) => row.creativeId === creativeId)
        .map((row) => row.id),
    );
    for (const [key, write] of this.writes) {
      if (
        write.creativeId !== creativeId ||
        write.pending ||
        ticket <= write.readAfter
      )
        continue;
      if (
        write.childId &&
        variants.some(
          (row) =>
            row.creativeId === creativeId &&
            row.id === write.childId &&
            row.parentVariantId === write.parentId,
        )
      )
        this.writes.delete(key);
      else
        write.readback = {
          ticket,
          candidates: variants.flatMap((row, index) =>
            row.creativeId === creativeId && matchesSubmitted(row, write)
              ? [{ id: row.id, ordinal: variants.length - index }]
              : [],
          ),
        };
      changed = true;
    }
    for (const [key, receipts] of this.missing) {
      const remaining = receipts.filter(
        (receipt) =>
          receipt.creativeId !== creativeId || !observed.has(receipt.childId),
      );
      if (remaining.length !== receipts.length) {
        if (remaining.length) this.missing.set(key, remaining);
        else this.missing.delete(key);
        changed = true;
      }
    }
    if (changed) this.publish();
  }
  begin(
    key: string,
    creativeId: string,
    parentId: string,
    identity: string,
    submitted: Parsed,
    resetDraft: ResumeDraft,
  ) {
    if (this.writes.has(key)) return null;
    const write: ChildWrite = {
      creativeId,
      parentId,
      identity,
      submitted,
      resetDraft,
      pending: true,
      readAfter: this.reads,
    };
    this.writes.set(key, write);
    this.publish();
    return write;
  }
  acknowledged(key: string, write: ChildWrite, childId: string) {
    if (this.writes.get(key) !== write || !write.pending) return;
    write.pending = false;
    write.readAfter = this.reads;
    write.childId = childId;
    this.drafts.set(write.identity, write.resetDraft);
    this.publish();
  }
  rejectDefault(key: string, write: ChildWrite, draft: ResumeDraft) {
    if (this.writes.get(key) !== write || !write.pending) return;
    this.writes.delete(key);
    this.drafts.set(write.identity, {
      ...draft,
      defaultRejected: true,
      language: null,
    });
    this.publish();
  }
  settled(key: string, write: ChildWrite, message?: string) {
    if (this.writes.get(key) !== write || !write.pending) return;
    write.pending = false;
    write.readAfter = this.reads;
    write.message = message;
    this.publish();
  }
  reviewOutcome(key: string, write: ChildWrite) {
    if (this.writes.get(key) !== write || write.pending || !write.readback)
      return false;
    if (write.childId)
      this.missing.set(key, [
        ...(this.missing.get(key) ?? []),
        { creativeId: write.creativeId, childId: write.childId },
      ]);
    this.drafts.set(write.identity, write.resetDraft);
    this.writes.delete(key);
    this.publish();
    return true;
  }
}

export function SavedVariantInputs(props: {
  api: CreativeWorkspaceApi;
  creative: SavedCreative;
  variant: SavedVariant;
  onSaved: () => void;
  notify: (message: string) => void;
  session?: SavedVariantSession;
}) {
  const workspace = useWorkspace(),
    auth = useAuth();
  const scope = JSON.stringify([
    workspaceScopeKey(workspace),
    auth.sessionId,
    auth.isLoaded,
    auth.isSignedIn,
  ]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: standalone use must retire private drafts and commands on every scope replacement.
  const localSession = useMemo(() => new SavedVariantSession(), [scope]);
  const inputIdentity = JSON.stringify([
    scope,
    props.creative.id,
    props.creative.formatKey,
    props.creative.modeKey,
    props.variant.id,
    props.variant.draftInput,
    props.variant.writingLanguage,
    props.variant.script,
  ]);
  if (
    workspace.status !== "ready" ||
    !auth.isLoaded ||
    !auth.isSignedIn ||
    !auth.sessionId ||
    props.api.isCurrent?.() === false
  )
    return null;
  return (
    <SavedInputs
      key={inputIdentity}
      identity={inputIdentity}
      {...props}
      session={props.session ?? localSession}
    />
  );
}

function SavedInputs({
  api,
  creative,
  variant,
  onSaved,
  notify,
  session,
  identity,
}: Parameters<typeof SavedVariantInputs>[0] & {
  session: SavedVariantSession;
  identity: string;
}) {
  const optionPrefix = useId();
  const parsed = useMemo(
    () => parseSavedVariantInput(creative, variant),
    [creative, variant],
  );
  useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  const savedLanguage = revisionLanguage(parsed, variant.writingLanguage);
  const [localDraft, setDraft] = useState<ResumeDraft>(
    () =>
      session.drafts.get(identity) ?? {
        editing: false,
        prompt: parsed?.input.prompt ?? "",
        language: savedLanguage,
        script: parsed?.script ?? "",
        options: parsed?.input.options,
      },
  );
  const draft = session.drafts.get(identity) ?? localDraft;
  const changeDraft = (patch: Partial<ResumeDraft>) => {
    const next = { ...(session.drafts.get(identity) ?? draft), ...patch };
    session.drafts.set(identity, next);
    setDraft(next);
  };
  const { editing, prompt, script, options, language } = draft;
  const setEditing = (value: boolean) => changeDraft({ editing: value });
  const setPrompt = (value: string) => changeDraft({ prompt: value });
  const setScript = (value: string) => changeDraft({ script: value });
  const setOptions = (
    value:
      | Record<string, unknown>
      | undefined
      | ((previous: ResumeDraft["options"]) => ResumeDraft["options"]),
  ) =>
    changeDraft({
      options:
        typeof value === "function"
          ? value((session.drafts.get(identity) ?? draft).options)
          : value,
    });
  const [error, setError] = useState("");
  const [reviewedRead, setReviewedRead] = useState<number | null>(null);
  const writeKey = JSON.stringify([creative.id, variant.id]);
  const trackedWrite = session.writes.get(writeKey);
  const blocked = Boolean(trackedWrite);
  const busy = trackedWrite?.pending ?? false;
  const alive = useRef(true),
    pending = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const current = () => alive.current && api.isCurrent?.() !== false;
  if (!parsed)
    return (
      <section aria-label="Saved variant inputs">
        <p role="alert">
          This saved variant has incomplete or unsupported inputs. They cannot
          be resumed without an explicit supported source mapping.
        </p>
      </section>
    );
  const refs = [
    ...(parsed.input.media ?? []),
    ...(parsed.input.sets ?? []).flatMap((set) => set.members),
  ];
  const requiredType = draftMediaType(creative.formatKey, creative.modeKey);
  const unavailable = creative.archivedAt || variant.lifecycle === "archived";
  async function save() {
    if (!parsed || !current() || pending.current || blocked || unavailable)
      return;
    if (language === null) return;
    const input = {
      ...parsed.input,
      prompt,
      ...(options
        ? {
            options: parsed.input.options?.language
              ? { ...options, language }
              : options,
          }
        : {}),
    };
    const checked = parseSavedVariantInput(creative, {
      ...variant,
      draftInput: input,
      script:
        parsed.script === undefined
          ? null
          : { language: language ?? "", body: { text: script } },
    });
    if (!checked) {
      setError(
        "Keep the saved format, source versions and supported option values before saving.",
      );
      return;
    }
    const write = session.begin(
      writeKey,
      creative.id,
      variant.id,
      identity,
      { ...checked, language },
      {
        editing: false,
        language: savedLanguage,
        prompt: parsed.input.prompt,
        script: parsed.script ?? "",
        options: parsed.input.options,
      },
    );
    if (!write) return;
    pending.current = true;
    setError("");
    try {
      // A child variant is the sole mutation: no parent title, original input,
      // quote, annotation, accounting, generation or dispatch is overwritten.
      const result = await api.request<{
        variant: { id: string; creativeId: string };
      }>(`${base}/creatives/${encodeURIComponent(creative.id)}/variants`, {
        method: "POST",
        body: JSON.stringify({
          parentVariantId: variant.id,
          input: checked.input,
          ...(checked.script === undefined ? {} : { script: checked.script }),
          ...(language ? { language } : {}),
        }),
      });
      if (
        !result.variant?.id ||
        result.variant.id === variant.id ||
        result.variant.creativeId !== creative.id
      )
        throw Error(
          "The saved child variant did not match this creative. Reload saved variants to reconcile.",
        );
      session.acknowledged(writeKey, write, result.variant.id);
      if (!current()) return;
      notify(
        "A new variant was saved. The original selected variant is unchanged.",
      );
      onSaved();
    } catch (cause) {
      if (
        language === undefined &&
        parsed.input.modeKey !== "ai:image" &&
        cause instanceof ApiError &&
        cause.status === 409 &&
        cause.message === "Choose a supported writing language for this draft."
      ) {
        session.rejectDefault(writeKey, write, draft);
        if (current()) setError(cause.message);
        return;
      }
      session.settled(
        writeKey,
        write,
        cause instanceof Error
          ? cause.message
          : "The save outcome is unavailable.",
      );
      if (current()) {
        setError(
          cause instanceof Error
            ? cause.message
            : "The save outcome is unavailable.",
        );
      }
    } finally {
      session.settled(writeKey, write);
      pending.current = false;
    }
  }
  return (
    <section aria-label="Saved variant inputs">
      <h3>Saved variant inputs</h3>
      <p>
        Format {parsed.input.formatKey} · mode {parsed.input.modeKey}
      </p>
      {variant.writingLanguage && (
        <p>
          Saved writing language · {variant.writingLanguage.language} ·{" "}
          {variant.writingLanguage.source}
          {variant.writingLanguage.version !== null &&
            ` version ${variant.writingLanguage.version}`}
        </p>
      )}
      <p>Saved prompt</p>
      <p style={{ whiteSpace: "pre-wrap" }}>
        {parsed.input.prompt || "No saved prompt text"}
      </p>
      {parsed.script !== undefined && (
        <>
          <p>Saved script · {parsed.language}</p>
          <p style={{ whiteSpace: "pre-wrap" }}>
            {parsed.script || "No saved script text"}
          </p>
        </>
      )}
      <dl>
        {Object.entries(parsed.input.options ?? {}).map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{String(value)}</dd>
          </div>
        ))}
      </dl>
      {!refs.length && (
        <p>
          No source media saved in this variant. This is an input draft, not a
          generated output.
        </p>
      )}
      <ol aria-label="Saved direct media">
        {(parsed.input.media ?? []).map((ref) => (
          <li key={ref.assetId}>
            <SavedSource api={api} source={ref} requiredType={requiredType} />
          </li>
        ))}
      </ol>
      <ol aria-label="Saved ordered sets">
        {(parsed.input.sets ?? []).map((set) => (
          <li key={set.setId}>
            <p>
              Set {set.setId} · version {set.version}
            </p>
            <ol aria-label={`Saved members ${set.setId}`}>
              {set.members.map((ref) => (
                <li key={ref.assetId}>
                  <SavedSource
                    api={api}
                    source={ref}
                    requiredType={requiredType}
                  />
                </li>
              ))}
            </ol>
          </li>
        ))}
      </ol>
      <p>
        Source previews check the exact saved version. Sets and source readiness
        are checked again when a new variant is saved.
      </p>
      {unavailable ? (
        <p role="alert">
          Archived creative or variant inputs cannot be resumed.
        </p>
      ) : (
        !editing &&
        !blocked && (
          <Button onClick={() => setEditing(true)}>
            Resume selected variant inputs
          </Button>
        )
      )}
      {editing && (
        <section aria-label="Resume saved inputs">
          <p>
            Save creates a new child variant. Saved source versions and member
            order remain explicit; generation requires its own supported
            workflow.
          </p>
          <label>
            Resumed prompt
            <textarea
              value={prompt}
              disabled={busy || blocked}
              maxLength={10000}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </label>
          {parsed.script !== undefined && (
            <label>
              Resumed script
              <textarea
                value={script}
                disabled={busy || blocked}
                maxLength={10000}
                onChange={(event) => setScript(event.target.value)}
              />
            </label>
          )}
          {parsed.input.modeKey !== "ai:image" && (
            <>
              {language === null && savedLanguage === null && (
                <p role="alert">
                  Saved writing languages disagree. Select the language for this
                  revision.
                </p>
              )}
              <label>
                {parsed.input.options?.language
                  ? "Saved option language"
                  : "Revision language"}
                <select
                  value={
                    language === undefined ? "workspace" : (language ?? "")
                  }
                  disabled={busy || blocked}
                  onChange={(event) => {
                    const next = writingLanguageSchema.safeParse(
                      event.target.value,
                    );
                    if (next.success) {
                      changeDraft({ language: next.data });
                      setError("");
                    } else if (
                      event.target.value === "workspace" &&
                      savedLanguage === undefined &&
                      !draft.defaultRejected
                    ) {
                      changeDraft({ language: undefined });
                    }
                  }}
                >
                  {savedLanguage === undefined && !draft.defaultRejected && (
                    <option value="workspace">Use workspace default</option>
                  )}
                  {language === null && (
                    <option value="" disabled>
                      Choose a language
                    </option>
                  )}
                  {writingLanguageSchema.options.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          {Object.entries(options ?? {}).map(([key, value]) => {
            if (key === "language") return null;
            const choices: Record<string, string[]> = {
              aspectRatio: ["9:16", "1:1", "16:9"],
              durationSeconds: ["15", "30", "60"],
              captionStyle: ["Classic", "Outline", "Yellow Pop", "Off"],
              mentionBrand: ["true", "false"],
            };
            const update = (raw: string) =>
              setOptions((previous) => ({
                ...previous,
                [key]:
                  key === "seed" || key === "durationSeconds"
                    ? raw.trim() === ""
                      ? ""
                      : Number(raw)
                    : key === "mentionBrand"
                      ? raw === "true"
                      : raw,
              }));
            return (
              <label key={key} htmlFor={`${optionPrefix}-${key}`}>
                Saved option {key}
                {choices[key] ? (
                  <select
                    id={`${optionPrefix}-${key}`}
                    value={String(value)}
                    disabled={busy || blocked}
                    onChange={(event) => update(event.target.value)}
                  >
                    {choices[key].map((choice) => (
                      <option key={choice}>{choice}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    id={`${optionPrefix}-${key}`}
                    type="number"
                    min={0}
                    max={2147483647}
                    value={String(value)}
                    disabled={busy || blocked}
                    onChange={(event) => update(event.target.value)}
                  />
                )}
              </label>
            );
          })}
          <Button
            disabled={busy || blocked || language === null}
            onClick={() => void save()}
          >
            {busy ? "Saving new variant…" : "Save as new variant"}
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              changeDraft({
                editing: false,
                language: savedLanguage,
                defaultRejected: false,
                prompt: parsed.input.prompt,
                script: parsed.script ?? "",
                options: parsed.input.options,
              });
              if (!blocked) setError("");
            }}
          >
            Cancel resume
          </Button>
        </section>
      )}
      {(error || trackedWrite?.message) && (
        <p role="alert">{error || trackedWrite?.message}</p>
      )}
      {busy && (
        <p role="status">
          A child variant save is still pending. Wait for its response before
          reconciling.
        </p>
      )}
      {blocked && (
        <>
          <p>
            Reload saved variants to reconcile before starting another save. A
            lost response may already have created a variant.
          </p>
          {!busy && trackedWrite?.childId && (
            <p>
              Saved child {trackedWrite.childId} has not yet been observed in a
              later saved-variant read.
            </p>
          )}
          {!busy && trackedWrite && !trackedWrite.childId && (
            <p>
              The earlier save outcome is unknown. A successful list read does
              not establish whether that request created a copy. Review the
              saved variants before starting another copy.
            </p>
          )}
          <Button disabled={busy} onClick={onSaved}>
            Reload saved variants
          </Button>
          {trackedWrite?.readback && (
            <section aria-label="Review earlier save outcome">
              {trackedWrite.readback.candidates.length > 0 ? (
                <>
                  <p>Saved children matching that submitted input:</p>
                  <ul>
                    {trackedWrite.readback.candidates.map(({ id, ordinal }) => (
                      <li key={id}>
                        Variant {ordinal} · <span>{id}</span>
                      </li>
                    ))}
                  </ul>
                  <p>
                    Choose the existing child in Saved variant to inspect or
                    edit it.
                  </p>
                </>
              ) : (
                <p>
                  No matching child was returned by this read. This does not
                  prove the earlier request created none.
                </p>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={reviewedRead === trackedWrite.readback.ticket}
                  onChange={(event) =>
                    setReviewedRead(
                      event.target.checked
                        ? (trackedWrite.readback?.ticket ?? null)
                        : null,
                    )
                  }
                />
                I reviewed the saved variants and understand another copy may
                duplicate an earlier save
              </label>
              <Button
                disabled={
                  reviewedRead !== trackedWrite.readback.ticket || !!unavailable
                }
                onClick={() => {
                  if (
                    current() &&
                    reviewedRead === trackedWrite.readback?.ticket &&
                    session.reviewOutcome(writeKey, trackedWrite)
                  ) {
                    setError("");
                    setReviewedRead(null);
                  }
                }}
              >
                Start a new parent copy after review
              </Button>
            </section>
          )}
        </>
      )}
      {!blocked && (session.missing.get(writeKey)?.length ?? 0) > 0 && (
        <Button onClick={onSaved}>Reload saved variants</Button>
      )}
      {(session.missing.get(writeKey) ?? []).map((receipt) => (
        <p role="alert" key={receipt.childId}>
          Saved child {receipt.childId} is still absent from the latest list.
          Another parent copy may duplicate it. This warning stays until the
          saved child is observed.
        </p>
      ))}
    </section>
  );
}

function SavedSource({
  api,
  source,
  requiredType,
}: {
  api: CreativeWorkspaceApi;
  source: z.infer<typeof reference>;
  requiredType?: "image" | "video";
}) {
  const [state, setState] = useState<{
    kind?: "image" | "video" | "audio";
    loading?: boolean;
    error?: string;
  }>({});
  const alive = useRef(true),
    sequence = useRef(0),
    pending = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      sequence.current++;
    };
  }, []);
  const current = () => alive.current && api.isCurrent?.() !== false;
  async function preview() {
    if (!current() || pending.current) return;
    pending.current = true;
    const attempt = ++sequence.current;
    setState({ loading: true });
    try {
      const { media } = await api.request<{
        media: {
          id: string;
          version: number;
          status: string;
          mimeType: string;
          mediaType: string;
        };
      }>(
        `${base}/media/${encodeURIComponent(source.assetId)}?version=${source.version}`,
      );
      if (!current() || attempt !== sequence.current) return;
      if (
        media.id !== source.assetId ||
        media.version !== source.version ||
        media.status !== "ready" ||
        !["image", "video", "audio"].includes(media.mediaType) ||
        !media.mimeType.startsWith(`${media.mediaType}/`) ||
        (requiredType && media.mediaType !== requiredType)
      )
        throw Error(
          "The exact saved source is unavailable or incompatible. Current media was not substituted.",
        );
      setState({ kind: media.mediaType as "image" | "video" | "audio" });
    } catch (cause) {
      if (current() && attempt === sequence.current)
        setState({
          error:
            cause instanceof Error
              ? cause.message
              : "Exact source preview is unavailable.",
        });
    } finally {
      pending.current = false;
    }
  }
  const workspace = useWorkspace();
  const src = `/api/workspaces/${encodeURIComponent(workspace.id ?? "")}/creative/media/${encodeURIComponent(source.assetId)}/preview?version=${source.version}`;
  const fail = () => {
    if (current())
      setState({
        error:
          "Exact source preview could not be loaded. Retry to check current access.",
      });
  };
  return (
    <div>
      <p>
        Media {source.assetId} · version {source.version}
      </p>
      <Button disabled={state.loading} onClick={() => void preview()}>
        {state.error
          ? "Retry exact source preview"
          : state.kind
            ? "Refresh exact source preview"
            : "Preview exact source"}
      </Button>
      {state.loading && <p role="status">Checking exact source access…</p>}
      {state.error && <p role="alert">{state.error}</p>}
      {state.kind === "image" && (
        <Image
          src={src}
          alt={`Saved source ${source.assetId} version ${source.version}`}
          width={480}
          height={480}
          unoptimized
          onError={fail}
        />
      )}
      {state.kind === "audio" && (
        // biome-ignore lint/a11y/useMediaCaption: saved media exposes no transcript resource
        <audio
          src={src}
          controls
          aria-label={`Saved source ${source.assetId} version ${source.version}`}
          onError={fail}
        />
      )}
      {state.kind === "video" && (
        // biome-ignore lint/a11y/useMediaCaption: saved media exposes no transcript resource
        <video
          src={src}
          controls
          aria-label={`Saved source ${source.assetId} version ${source.version}`}
          onError={fail}
        />
      )}
    </div>
  );
}
