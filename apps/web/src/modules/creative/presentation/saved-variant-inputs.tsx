"use client";

import { useAuth } from "@clerk/nextjs";
import Image from "next/image";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { formats } from "@/components/fastlane/data";
import { Button } from "@/components/fastlane/ui";
import {
  type CreativeWorkspaceApi,
  useWorkspace,
  workspaceScopeKey,
} from "../client/workspace-client";
import { draftMediaType } from "../domain/format-input";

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
      language: z.enum(["en", "es", "fr", "de"]).optional(),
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
  creativeId: string;
  lifecycle: string;
  draftInput: Record<string, unknown>;
  script: { language: string; body: Record<string, unknown> } | null;
};
type Parsed = {
  input: Input;
  script?: string;
  language?: "en" | "es" | "fr" | "de";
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
  const language = z
    .enum(["en", "es", "fr", "de"])
    .safeParse(variant.script.language);
  if (
    !language.success ||
    Object.keys(variant.script.body).some((key) => key !== "text") ||
    typeof variant.script.body.text !== "string" ||
    variant.script.body.text.length > 10_000
  )
    return null;
  return { input, script: variant.script.body.text, language: language.data };
}

export function SavedVariantInputs(props: {
  api: CreativeWorkspaceApi;
  creative: SavedCreative;
  variant: SavedVariant;
  onSaved: () => void;
  notify: (message: string) => void;
}) {
  const workspace = useWorkspace(),
    auth = useAuth();
  const scope = JSON.stringify([
    workspaceScopeKey(workspace),
    auth.sessionId,
    auth.isLoaded,
    auth.isSignedIn,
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
      key={JSON.stringify([
        scope,
        props.creative.id,
        props.creative.archivedAt,
        props.variant,
      ])}
      {...props}
    />
  );
}

function SavedInputs({
  api,
  creative,
  variant,
  onSaved,
  notify,
}: Parameters<typeof SavedVariantInputs>[0]) {
  const optionPrefix = useId();
  const parsed = useMemo(
    () => parseSavedVariantInput(creative, variant),
    [creative, variant],
  );
  const [editing, setEditing] = useState(false),
    [prompt, setPrompt] = useState(parsed?.input.prompt ?? ""),
    [script, setScript] = useState(parsed?.script ?? "");
  const [options, setOptions] = useState<Record<string, unknown> | undefined>(
      parsed?.input.options,
    ),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [blocked, setBlocked] = useState(false);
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
    const input = { ...parsed.input, prompt, ...(options ? { options } : {}) };
    const checked = parseSavedVariantInput(creative, {
      ...variant,
      draftInput: input,
      script:
        parsed.script === undefined
          ? null
          : { language: parsed.language ?? "", body: { text: script } },
    });
    if (!checked) {
      setError(
        "Keep the saved format, source versions and supported option values before saving.",
      );
      return;
    }
    pending.current = true;
    setBusy(true);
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
          ...(checked.script === undefined
            ? {}
            : { script: checked.script, language: checked.language }),
        }),
      });
      if (!current()) return;
      if (
        !result.variant?.id ||
        result.variant.id === variant.id ||
        result.variant.creativeId !== creative.id
      )
        throw Error(
          "The saved child variant did not match this creative. Reload saved variants to reconcile.",
        );
      setEditing(false);
      setBlocked(true);
      notify(
        "A new variant was saved. The original selected variant is unchanged.",
      );
      onSaved();
    } catch (cause) {
      if (current()) {
        setError(
          cause instanceof Error
            ? cause.message
            : "The save outcome is unavailable.",
        );
        setBlocked(true);
      }
    } finally {
      pending.current = false;
      if (current()) setBusy(false);
    }
  }
  return (
    <section aria-label="Saved variant inputs">
      <h3>Saved variant inputs</h3>
      <p>
        Format {parsed.input.formatKey} · mode {parsed.input.modeKey}
      </p>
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
          {Object.entries(options ?? {}).map(([key, value]) => {
            const choices: Record<string, string[]> = {
              aspectRatio: ["9:16", "1:1", "16:9"],
              durationSeconds: ["15", "30", "60"],
              language: ["en", "es", "fr", "de"],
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
          <Button disabled={busy || blocked} onClick={() => void save()}>
            {busy ? "Saving new variant…" : "Save as new variant"}
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              setEditing(false);
              setPrompt(parsed.input.prompt);
              setScript(parsed.script ?? "");
              setOptions(parsed.input.options);
              if (!blocked) setError("");
            }}
          >
            Cancel resume
          </Button>
        </section>
      )}
      {error && <p role="alert">{error}</p>}
      {blocked && (
        <p>
          Reload saved variants to reconcile before starting another save. A
          lost response may already have created a variant.
        </p>
      )}
      {blocked && (
        <Button disabled={busy} onClick={onSaved}>
          Reload saved variants
        </Button>
      )}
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
    kind?: "image" | "video";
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
        !["image", "video"].includes(media.mediaType) ||
        !media.mimeType.startsWith(`${media.mediaType}/`) ||
        (requiredType && media.mediaType !== requiredType)
      )
        throw Error(
          "The exact saved source is unavailable or incompatible. Current media was not substituted.",
        );
      setState({ kind: media.mediaType as "image" | "video" });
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
