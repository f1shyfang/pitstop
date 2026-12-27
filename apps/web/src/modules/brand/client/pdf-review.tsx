"use client";
import { useEffect, useRef, useState } from "react";
import type { BrandProfile } from "../domain/model";
import {
  type KitField,
  kitFields,
  kitLimit,
  type PdfCandidates,
  pdfLimit,
} from "../domain/pdf-kit";
import type { BrandRequest } from "./brand-client";

type Preview = {
  workspaceId: string;
  revision: number;
  candidates: PdfCandidates;
};
type Props = {
  profile: BrandProfile;
  request: BrandRequest;
  disabled: boolean;
  mutate: (
    path: string,
    method: string,
    body: Record<string, unknown>,
  ) => Promise<{ profile: BrandProfile } | null>;
};
const path = "/api/brand/:workspaceId/pdf-preview";
const stack = {
  display: "grid",
  gap: 12,
  minWidth: 0,
  overflowWrap: "anywhere",
} as const;

export function PdfReview({ profile, request, disabled, mutate }: Props) {
  const [available, setAvailable] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [file, setFile] = useState<File>();
  const [rights, setRights] = useState(false);
  const [edits, setEdits] = useState<
    Partial<Record<KitField, { original: string; value: string }>>
  >({});
  const [stats, setStats] = useState({ saved: 0, corrected: 0, skipped: 0 });
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const running = useRef(false);
  const busy = pending || disabled;
  const stale =
    preview &&
    (preview.workspaceId !== profile.workspaceId ||
      preview.revision !== profile.revision);
  useEffect(() => {
    const controller = new AbortController();
    request<{ available: boolean }>(path, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setAvailable(result.available === true);
      })
      .catch(() => {
        if (!controller.signal.aborted) setAvailable(false);
      });
    return () => controller.abort();
  }, [request]);
  if (!available) return null;

  function reset() {
    setFile(undefined);
    setRights(false);
    setEdits({});
    setPreview(undefined);
    setError("");
    setStats({ saved: 0, corrected: 0, skipped: 0 });
  }
  function failure(cause: unknown) {
    const status =
      cause && typeof cause === "object" && "status" in cause
        ? cause.status
        : null;
    if (status === 401 || status === 403 || status === 404) {
      reset();
      setAvailable(false);
    } else if (status === 409) {
      reset();
      setError(
        "Brand details changed. Reload your profile before starting a new review.",
      );
    } else if (status === 422) {
      setError(
        "No usable suggestions. Choose a selectable-text PDF with labelled fields.",
      );
    } else {
      setError(
        "Review unavailable. Check access and reload your profile before retrying.",
      );
    }
  }
  async function extract() {
    if (running.current || busy || !rights || !file) return;
    running.current = true;
    setPending(true);
    setError("");
    try {
      const result = await request<Preview>(path, {
        method: "POST",
        body: file,
        headers: {
          "Content-Type": "application/pdf",
          "X-Brand-Pdf-Rights": "confirmed",
          "X-Brand-Revision": String(profile.revision),
        },
      });
      if (
        result.workspaceId !== profile.workspaceId ||
        result.revision !== profile.revision
      )
        throw new Error("Stale document review");
      setPreview(result);
      setFile(undefined);
      setRights(false);
    } catch (cause) {
      failure(cause);
    } finally {
      running.current = false;
      setPending(false);
    }
  }
  function complete(
    field: KitField,
    revision: number,
    corrected: boolean | null,
  ) {
    if (!preview) return;
    setPreview({
      ...preview,
      revision,
      candidates: preview.candidates.filter((row) => row.field !== field),
    });
    setEdits({ ...edits, [field]: undefined });
    setStats((previous) => ({
      saved: previous.saved + Number(corrected !== null),
      corrected: previous.corrected + Number(corrected === true),
      skipped: previous.skipped + Number(corrected === null),
    }));
  }
  async function save(field: KitField, options: string[]) {
    const edit = edits[field];
    if (running.current || busy || stale || !edit?.value.trim() || !preview)
      return;
    running.current = true;
    setPending(true);
    setError("");
    const value = edit.value.trim();
    try {
      const response =
        field === "voice"
          ? await mutate("/api/brand/:workspaceId/rules", "POST", {
              kind: "do",
              text: value,
            })
          : await mutate("/api/brand/:workspaceId/profile", "PATCH", {
              patch: { [field]: value },
            });
      const saved = response?.profile;
      if (!saved) return;
      if (
        saved.workspaceId !== preview.workspaceId ||
        saved.revision !== preview.revision + 1 ||
        (field === "voice"
          ? !saved.rules.some(
              (rule) => rule.kind === "do" && rule.text === value,
            )
          : saved.fields[field]?.value !== value)
      ) {
        throw new Error("Check current values");
      }
      complete(field, saved.revision, !options.includes(value));
    } catch (cause) {
      failure(cause);
    } finally {
      running.current = false;
      setPending(false);
    }
  }

  return (
    <section className="brand-group" aria-label="PDF brand kit">
      <h2 className="label">PDF brand kit · Local pilot</h2>
      <div className="surface" style={stack}>
        {!preview ? (
          <>
            <p>
              Review a text PDF up to 2 MiB. Use labelled lines such as “Name”,
              “Audience” and “Voice” followed by a colon. Your local server
              reads the file without storing it.
            </p>
            <label>
              Brand kit PDF
              <input
                type="file"
                accept="application/pdf"
                disabled={busy}
                onChange={(event) => {
                  const picked = event.target.files?.[0];
                  setRights(false);
                  setError("");
                  if (
                    picked &&
                    (picked.type !== "application/pdf" ||
                      !picked.size ||
                      picked.size > pdfLimit)
                  ) {
                    setFile(undefined);
                    setError("Choose a nonempty PDF up to 2 MiB.");
                  } else setFile(picked);
                }}
              />
            </label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={rights}
                disabled={busy || !file}
                onChange={(event) => setRights(event.target.checked)}
              />
              I have permission to process this document for this workspace.
            </label>
            <button
              type="button"
              className="button"
              disabled={busy || !file || !rights}
              onClick={() => void extract()}
            >
              Review PDF
            </button>
          </>
        ) : (
          <>
            <p role="status">
              Saved {stats.saved} · Corrected {stats.corrected} · Skipped{" "}
              {stats.skipped}
            </p>
            {stale && !pending ? (
              <p role="alert">The profile changed. Start a new review.</p>
            ) : (
              <>
                {preview.candidates.length > 0 && (
                  <p>
                    Check each suggestion against the source. Each save changes
                    the shared profile. Voice requires a separate rule decision.
                  </p>
                )}
                {preview.candidates.map(({ field, options }) => {
                  const edit = edits[field];
                  return (
                    <fieldset key={field} disabled={busy} style={stack}>
                      <legend>{kitFields[field]}</legend>
                      {field !== "voice" && (
                        <small>
                          Current value:{" "}
                          {profile.fields[field]?.value ?? "Empty"}
                        </small>
                      )}
                      {options.length > 1 && (
                        <strong>
                          Conflicting values. Choose one to review.
                        </strong>
                      )}
                      {options.map((option) => (
                        <label key={option} className="checkbox-row">
                          <input
                            type="radio"
                            name={`pdf-candidate-${field}`}
                            checked={edit?.original === option}
                            onChange={() =>
                              setEdits({
                                ...edits,
                                [field]: { original: option, value: option },
                              })
                            }
                          />
                          {option}
                        </label>
                      ))}
                      {edit && (
                        <>
                          <label>
                            Review {kitFields[field]}
                            <textarea
                              autoComplete="off"
                              spellCheck={false}
                              value={edit.value}
                              maxLength={kitLimit(field)}
                              onChange={(event) =>
                                setEdits({
                                  ...edits,
                                  [field]: {
                                    ...edit,
                                    value: event.target.value,
                                  },
                                })
                              }
                            />
                          </label>
                          <button
                            type="button"
                            className="button dark"
                            disabled={!edit.value.trim()}
                            onClick={() => void save(field, options)}
                          >
                            {field === "voice"
                              ? "Add voice as a Do rule"
                              : `Save ${kitFields[field]}`}
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="button"
                        onClick={() => complete(field, preview.revision, null)}
                      >
                        Skip {kitFields[field]}
                      </button>
                    </fieldset>
                  );
                })}
              </>
            )}
            <button
              type="button"
              className="button"
              disabled={pending}
              onClick={reset}
            >
              {preview.candidates.length
                ? "Discard remaining suggestions"
                : "Finish review"}
            </button>
          </>
        )}
        {pending && (
          <span role="status">
            {preview ? "Saving selection…" : "Reading PDF…"}
          </span>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
  );
}
