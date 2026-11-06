"use client";

import {
  type AnalysisPayload,
  type AnalysisRecord,
  analysisContentTypes,
  analysisPayloadSchema,
  validateAnalysisSpans,
} from "@repo/datasets/analysis";
import { type FormEvent, useState } from "react";
import { libraryRequest } from "./library-client";
import type { LibraryPost } from "./post-library";
import styles from "./post-library.module.css";

type ContentType = AnalysisPayload["contentTypes"][number]["type"];
type SectionRole = AnalysisPayload["sections"][number]["role"];
type SectionFormat = AnalysisPayload["sections"][number]["format"];
type EvidenceDraft = { id: string; quote: string };
const evidenceDraft = (quote: string): EvidenceDraft => ({
  id: crypto.randomUUID(),
  quote,
});
type ContentDraft = {
  type: ContentType;
  explanation: string;
  evidenceQuotes: EvidenceDraft[];
};
type SectionDraft = {
  id: string;
  role: SectionRole;
  quote: string;
  purpose: string;
  format: SectionFormat;
};
type Draft = {
  stage: AnalysisPayload["funnel"]["stage"];
  funnelExplanation: string;
  funnelEvidence: EvidenceDraft[];
  contentTypes: ContentDraft[];
  selectedTypes: ContentType[];
  sections: SectionDraft[];
  requires: AnalysisPayload["requires"];
};

const contentNames: Record<ContentType, string> = {
  informative: "Informative",
  educational: "Educational",
  personal_anecdote: "Personal anecdote",
  opinion: "Opinion",
  case_study: "Case study",
  promotional: "Promotional",
  announcement: "Announcement",
  entertaining: "Entertaining",
  inspirational: "Inspirational",
};
const stages: Array<{
  value: AnalysisPayload["funnel"]["stage"];
  label: string;
}> = [
  { value: "awareness", label: "Awareness" },
  { value: "consideration", label: "Consideration" },
  { value: "conversion", label: "Conversion" },
  { value: "unclear", label: "Unclear" },
];
const roles: Array<{ value: SectionRole; label: string }> = [
  { value: "hook", label: "Hook" },
  { value: "setup", label: "Setup" },
  { value: "problem", label: "Problem" },
  { value: "insight", label: "Insight" },
  { value: "evidence", label: "Evidence" },
  { value: "takeaway", label: "Takeaway" },
  { value: "cta", label: "Call to action" },
];
const requirements: Array<{
  value: AnalysisPayload["requires"][number];
  label: string;
}> = [
  { value: "personal_experience", label: "Personal experience" },
  { value: "customer_result", label: "Customer result" },
  { value: "metric", label: "Metric" },
];

function initialDraft(post: LibraryPost): Draft {
  const payload = post.analysis?.payload;
  const contentTypes =
    payload?.contentTypes.map((item) => ({
      type: item.type,
      explanation: item.explanation,
      evidenceQuotes: item.evidence.map((span) => evidenceDraft(span.quote)),
    })) ?? [];
  return {
    stage: payload?.funnel.stage ?? "awareness",
    funnelExplanation: payload?.funnel.explanation ?? "",
    funnelEvidence: payload?.funnel.evidence.map((span) =>
      evidenceDraft(span.quote),
    ) ?? [evidenceDraft("")],
    contentTypes,
    selectedTypes: contentTypes.map((item) => item.type),
    sections:
      payload?.sections.map(({ id, role, quote, purpose, format }) => ({
        id,
        role,
        quote,
        purpose,
        format,
      })) ?? [],
    requires: payload?.requires ?? [],
  };
}

function exactSpan(body: string, quote: string, fromUtf16 = 0) {
  if (!quote)
    throw new Error("Enter a passage copied exactly from the original post.");
  const utf16Start = body.indexOf(quote, fromUtf16);
  if (utf16Start < 0)
    throw new Error(
      "Every supporting passage must match the original post exactly.",
    );
  const start = Array.from(body.slice(0, utf16Start)).length;
  const end = start + Array.from(quote).length;
  return { start, end, quote, utf16End: utf16Start + quote.length };
}

export default function AnalysisEditor({
  post,
  onSaved,
}: {
  post: LibraryPost;
  onSaved: (analysis: AnalysisRecord) => void;
}) {
  const [draft, setDraft] = useState(() => initialDraft(post));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const body = post.observed.body ?? "";

  function updateType(type: ContentType, update: Partial<ContentDraft>) {
    setDraft((current) => ({
      ...current,
      contentTypes: current.contentTypes.map((item) =>
        item.type === type ? { ...item, ...update } : item,
      ),
    }));
  }

  function toggleType(type: ContentType, checked: boolean) {
    setDraft((current) => {
      const contentTypes = current.contentTypes.some(
        (item) => item.type === type,
      )
        ? current.contentTypes
        : [
            ...current.contentTypes,
            { type, explanation: "", evidenceQuotes: [evidenceDraft("")] },
          ];
      return {
        ...current,
        contentTypes,
        selectedTypes: checked
          ? [...current.selectedTypes, type]
          : current.selectedTypes.filter((item) => item !== type),
      };
    });
  }

  function updateSection(index: number, update: Partial<SectionDraft>) {
    setDraft((current) => ({
      ...current,
      sections: current.sections.map((section, i) =>
        i === index ? { ...section, ...update } : section,
      ),
    }));
  }

  function moveSection(index: number, delta: -1 | 1) {
    setDraft((current) => {
      const next = [...current.sections];
      const target = index + delta;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target], next[index]];
      return { ...current, sections: next };
    });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const funnelEvidence = draft.funnelEvidence.map(({ quote }) => {
        const { start, end } = exactSpan(body, quote);
        return { start, end, quote };
      });
      const contentTypes = draft.selectedTypes.map((type) => {
        const item = draft.contentTypes.find(
          (candidate) => candidate.type === type,
        );
        if (!item?.explanation.trim())
          throw new Error(`${contentNames[type]} needs its own explanation.`);
        const evidence = item.evidenceQuotes.map(({ quote }) => {
          const { start, end } = exactSpan(body, quote);
          return { start, end, quote };
        });
        return { type, explanation: item.explanation, evidence };
      });
      let sectionCursor = 0;
      const sections = draft.sections.map((section) => {
        const span = exactSpan(body, section.quote, sectionCursor);
        sectionCursor = span.utf16End;
        return {
          id: section.id,
          role: section.role,
          start: span.start,
          end: span.end,
          quote: section.quote,
          purpose: section.purpose,
          format: section.format,
        };
      });
      const payload: AnalysisPayload = {
        schemaVersion: 1,
        taxonomyVersion: "post-library-v1",
        funnel: {
          stage: draft.stage,
          explanation: draft.funnelExplanation,
          evidence: funnelEvidence,
        },
        contentTypes,
        sections,
        requires: draft.requires,
      };
      const parsed = analysisPayloadSchema.parse(payload);
      if (!validateAnalysisSpans(parsed, body))
        throw new Error(
          "Evidence must match exact passages in the original post.",
        );
      const value = await libraryRequest<{ analysis: AnalysisRecord }>(
        `/api/datasets/posts/${post.id}/analysis`,
        {
          method: "PATCH",
          body: JSON.stringify({
            expectedVersion: post.analysis?.version ?? 0,
            expectedRevision: post.revision_id,
            payload: parsed,
          }),
        },
      );
      onSaved(value.analysis);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The analysis could not be saved. Check the passages and try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={styles.editor} onSubmit={(event) => void save(event)}>
      <h4>
        {post.analysis
          ? "Correct this interpretation"
          : "Create a manual interpretation"}
      </h4>
      <blockquote aria-label="Original source post">
        {body || "No readable source text was recorded."}
      </blockquote>
      <p className={styles.disclosure}>
        Supporting passages must be copied exactly from this source. Section
        passages must follow the source order.
      </p>
      <fieldset disabled={busy}>
        <legend>Analysis</legend>
        <label>
          Funnel stage
          <select
            aria-label="Funnel stage"
            value={draft.stage}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                stage: event.target.value as Draft["stage"],
              }))
            }
          >
            {stages.map((stage) => (
              <option key={stage.value} value={stage.value}>
                {stage.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Funnel explanation
          <textarea
            required
            maxLength={2000}
            aria-label="Funnel explanation"
            value={draft.funnelExplanation}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                funnelExplanation: event.target.value,
              }))
            }
          />
        </label>
        <fieldset>
          <legend>Funnel evidence</legend>
          {draft.funnelEvidence.map(({ id, quote }, index) => (
            <div key={id}>
              <label>
                Funnel evidence quote {index + 1}
                <textarea
                  required
                  maxLength={1000}
                  aria-label={`Funnel evidence quote ${index + 1}`}
                  value={quote}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      funnelEvidence: current.funnelEvidence.map((value, i) =>
                        i === index
                          ? { ...value, quote: event.target.value }
                          : value,
                      ),
                    }))
                  }
                />
              </label>
              {draft.funnelEvidence.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setDraft((current) => ({
                      ...current,
                      funnelEvidence: current.funnelEvidence.filter(
                        (_, i) => i !== index,
                      ),
                    }))
                  }
                >
                  Remove funnel evidence {index + 1}
                </button>
              )}
            </div>
          ))}
          <button
            type="button"
            disabled={draft.funnelEvidence.length >= 20}
            onClick={() =>
              setDraft((current) => ({
                ...current,
                funnelEvidence: [...current.funnelEvidence, evidenceDraft("")],
              }))
            }
          >
            Add funnel evidence
          </button>
        </fieldset>

        <fieldset>
          <legend>Content types</legend>
          {analysisContentTypes.map((type) => (
            <label className={styles.checkbox} key={type}>
              <input
                type="checkbox"
                checked={draft.selectedTypes.includes(type)}
                onChange={(event) => toggleType(type, event.target.checked)}
              />
              {contentNames[type]}
            </label>
          ))}
          {draft.selectedTypes.map((type) => {
            const item = draft.contentTypes.find(
              (candidate) => candidate.type === type,
            );
            if (!item) return null;
            return (
              <fieldset key={type}>
                <legend>{contentNames[type]} details</legend>
                <label>
                  {contentNames[type]} explanation
                  <textarea
                    required
                    maxLength={2000}
                    aria-label={`${contentNames[type]} explanation`}
                    value={item.explanation}
                    onChange={(event) =>
                      updateType(type, { explanation: event.target.value })
                    }
                  />
                </label>
                {item.evidenceQuotes.map(({ id, quote }, index) => (
                  <div key={id}>
                    <label>
                      {contentNames[type]} evidence quote {index + 1}
                      <textarea
                        required
                        maxLength={1000}
                        aria-label={`${contentNames[type]} evidence quote ${index + 1}`}
                        value={quote}
                        onChange={(event) =>
                          updateType(type, {
                            evidenceQuotes: item.evidenceQuotes.map(
                              (value, i) =>
                                i === index
                                  ? { ...value, quote: event.target.value }
                                  : value,
                            ),
                          })
                        }
                      />
                    </label>
                    {item.evidenceQuotes.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          updateType(type, {
                            evidenceQuotes: item.evidenceQuotes.filter(
                              (_, i) => i !== index,
                            ),
                          })
                        }
                      >
                        Remove {contentNames[type]} evidence {index + 1}
                      </button>
                    )}
                  </div>
                ))}
                <button
                  type="button"
                  disabled={item.evidenceQuotes.length >= 20}
                  onClick={() =>
                    updateType(type, {
                      evidenceQuotes: [
                        ...item.evidenceQuotes,
                        evidenceDraft(""),
                      ],
                    })
                  }
                >
                  Add {contentNames[type]} evidence
                </button>
              </fieldset>
            );
          })}
        </fieldset>

        <fieldset>
          <legend>Post structure, in source order</legend>
          {draft.sections.map((section, index) => (
            <fieldset className={styles.sections} key={section.id}>
              <legend>Section {index + 1}</legend>
              <label>
                Section {index + 1} role
                <select
                  aria-label={`Section ${index + 1} role`}
                  value={section.role}
                  onChange={(event) =>
                    updateSection(index, {
                      role: event.target.value as SectionRole,
                    })
                  }
                >
                  {roles.map((role) => (
                    <option key={role.value} value={role.value}>
                      {role.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Section {index + 1} quote
                <textarea
                  required
                  maxLength={5000}
                  aria-label={`Section ${index + 1} quote`}
                  value={section.quote}
                  onChange={(event) =>
                    updateSection(index, { quote: event.target.value })
                  }
                />
              </label>
              <label>
                Section {index + 1} purpose
                <textarea
                  required
                  maxLength={1000}
                  aria-label={`Section ${index + 1} purpose`}
                  value={section.purpose}
                  onChange={(event) =>
                    updateSection(index, { purpose: event.target.value })
                  }
                />
              </label>
              <label>
                Section {index + 1} format
                <select
                  aria-label={`Section ${index + 1} format`}
                  value={section.format}
                  onChange={(event) =>
                    updateSection(index, {
                      format: event.target.value as SectionFormat,
                    })
                  }
                >
                  <option value="paragraph">Paragraph</option>
                  <option value="list">List</option>
                  <option value="line">Line</option>
                </select>
              </label>
              <div className={styles.tools}>
                <button
                  type="button"
                  aria-label={`Move section ${index + 1} up`}
                  disabled={index === 0}
                  onClick={() => moveSection(index, -1)}
                >
                  Move up
                </button>
                <button
                  type="button"
                  aria-label={`Move section ${index + 1} down`}
                  disabled={index === draft.sections.length - 1}
                  onClick={() => moveSection(index, 1)}
                >
                  Move down
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setDraft((current) => ({
                      ...current,
                      sections: current.sections.filter((_, i) => i !== index),
                    }))
                  }
                >
                  Remove section {index + 1}
                </button>
              </div>
            </fieldset>
          ))}
          <button
            type="button"
            disabled={draft.sections.length >= 100}
            onClick={() =>
              setDraft((current) => ({
                ...current,
                sections: [
                  ...current.sections,
                  {
                    id: crypto.randomUUID(),
                    role: "hook",
                    quote: "",
                    purpose: "",
                    format: "paragraph",
                  },
                ],
              }))
            }
          >
            Add section
          </button>
        </fieldset>

        <fieldset>
          <legend>Requirements a future draft needs</legend>
          {requirements.map((requirement) => (
            <label className={styles.checkbox} key={requirement.value}>
              <input
                type="checkbox"
                checked={draft.requires.includes(requirement.value)}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    requires: event.target.checked
                      ? [...current.requires, requirement.value]
                      : current.requires.filter(
                          (value) => value !== requirement.value,
                        ),
                  }))
                }
              />
              {requirement.label}
            </label>
          ))}
        </fieldset>
      </fieldset>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <button type="submit" disabled={busy}>
        {busy
          ? "Saving analysis…"
          : post.analysis
            ? "Save correction"
            : "Save manual analysis"}
      </button>
    </form>
  );
}
