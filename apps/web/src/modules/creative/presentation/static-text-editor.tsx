"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/fastlane/ui";
import type { CreativeWorkspaceApi } from "../client/workspace-scope";
import {
  STATIC_TEXT_MAX_LENGTH,
  type StaticTextComposition,
  staticTextCompositionSchema,
  staticTextStyles,
} from "../domain/static-text-draft";
export const staticTextStyleLabels: Record<
  (typeof staticTextStyles)[number],
  string
> = {
  tiktok_classic: "TikTok classic",
  bold_impact: "Bold impact",
  snapchat: "Snapchat",
  white_box: "White box",
  yellow_pop: "Yellow pop",
  clean_karaoke: "Clean karaoke",
  script_playful: "Script playful",
};
export function supportsStaticText(value: unknown) {
  const parsed = z
    .object({
      staticTextComposition: z.object({
        version: z.literal(1),
        maxTextLength: z.literal(STATIC_TEXT_MAX_LENGTH),
        textStyles: z.array(z.string()),
      }),
    })
    .safeParse(value);
  return (
    parsed.success &&
    JSON.stringify(parsed.data.staticTextComposition.textStyles) ===
      JSON.stringify(staticTextStyles)
  );
}
export function staticTextProblem(value: unknown) {
  return staticTextCompositionSchema.safeParse(value).success
    ? ""
    : "Keep at most 10000 well-formed plain text characters, ordinary newlines/tabs and a supported style. Your text has not been changed.";
}
export function useStaticTextDiscovery(
  api: CreativeWorkspaceApi,
  scope: string,
  automatic: boolean,
) {
  const [state, setState] = useState({
    loading: false,
    supported: false,
    error: "",
  });
  const alive = useRef(true),
    sequence = useRef(0),
    busy = useRef(false),
    owner = useRef(scope);
  owner.current = scope;
  const load = useCallback(async () => {
    if (!alive.current || busy.current || api.isCurrent?.() === false) return;
    const captured = scope,
      ticket = ++sequence.current;
    busy.current = true;
    setState({ loading: true, supported: false, error: "" });
    const valid = () =>
      alive.current &&
      captured === owner.current &&
      ticket === sequence.current &&
      api.isCurrent?.() !== false;
    try {
      const result = await api.request<{
        capabilities: Array<{
          formatKey: string;
          modeKey: string;
          draftInput?: unknown;
        }>;
      }>("/api/workspaces/:workspaceId/creative/capabilities", {
        cache: "no-store",
      });
      if (!valid()) return;
      const row = result.capabilities?.find(
        (row) => row.formatKey === "wall-of-text" && row.modeKey === "image",
      );
      setState({
        loading: false,
        supported: supportsStaticText(row?.draftInput),
        error: "",
      });
    } catch {
      if (valid())
        setState({
          loading: false,
          supported: false,
          error:
            "Static draft support could not be checked. Retry to verify before saving.",
        });
    } finally {
      if (valid()) busy.current = false;
    }
  }, [api, scope]);
  useEffect(() => {
    alive.current = true;
    if (automatic) void load();
    return () => {
      alive.current = false;
      sequence.current++;
      busy.current = false;
    };
  }, [automatic, load]);
  return { ...state, load };
}
export function StaticTextEditor({
  value,
  onChange,
  disabled = false,
  readOnly = false,
}: {
  value: StaticTextComposition;
  onChange?: (value: StaticTextComposition) => void;
  disabled?: boolean;
  readOnly?: boolean;
}) {
  const apply = (next: StaticTextComposition) => {
    if (!disabled && !readOnly) onChange?.(next);
  };
  return (
    <section
      aria-label={
        readOnly ? "Saved static text composition" : "Static text composition"
      }
    >
      <p>
        Private static text draft only. No image is rendered, generated,
        exported or published. Style names record your choice; they do not
        define a font or pixel layout.
      </p>
      {readOnly ? (
        <>
          <p style={{ whiteSpace: "pre-wrap" }}>
            {value.text || "Empty text draft"}
          </p>
          <p>
            {value.textStyle
              ? staticTextStyleLabels[value.textStyle]
              : "No explicit text style"}
          </p>
        </>
      ) : (
        <>
          <label>
            Text on image
            <textarea
              rows={8}
              maxLength={STATIC_TEXT_MAX_LENGTH}
              value={value.text}
              disabled={disabled}
              onChange={(event) =>
                apply({ ...value, text: event.target.value })
              }
            />
          </label>
          <label>
            Post text style
            <select
              value={value.textStyle ?? ""}
              disabled={disabled}
              onChange={(event) => {
                const next = { ...value },
                  style = staticTextStyles.find(
                    (style) => style === event.target.value,
                  );
                if (style) next.textStyle = style;
                else delete next.textStyle;
                apply(next);
              }}
            >
              <option value="">No explicit style</option>
              {staticTextStyles.map((style) => (
                <option key={style} value={style}>
                  {staticTextStyleLabels[style]}
                </option>
              ))}
            </select>
          </label>
          {!value.text.trim() && (
            <p>
              This is an incomplete empty text draft. It can be saved; it is not
              render-ready.
            </p>
          )}
        </>
      )}
    </section>
  );
}
export function StaticTextSupport({
  loading,
  error,
  supported,
  onRetry,
  disabled = false,
}: {
  loading: boolean;
  error: string;
  supported: boolean;
  onRetry: () => void;
  disabled?: boolean;
}) {
  return (
    <>
      <p role="status">
        {loading
          ? "Checking static draft support…"
          : supported
            ? "Static text draft authoring supported. Rendering remains unavailable."
            : "Static text draft authoring unavailable. Existing content is preserved."}
      </p>
      {error && <p role="alert">{error}</p>}
      <Button disabled={loading || disabled} onClick={onRetry}>
        {error ? "Retry static draft support" : "Check static draft support"}
      </Button>
    </>
  );
}
