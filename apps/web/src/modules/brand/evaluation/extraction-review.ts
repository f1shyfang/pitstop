import {
  type KitField as Field,
  kitFields,
  type PdfCandidates,
  pdfCandidates,
  type KitSelection as Suggestions,
} from "../domain/pdf-kit";

// Historical single-answer fixtures must still reject conflicting fields.
export function pdfSuggestions(text: string): Suggestions {
  const result: Suggestions = {};
  for (const { field, options } of pdfCandidates(text)) {
    if (options.length !== 1) throw new Error("Ambiguous PDF suggestion");
    result[field] = options[0];
  }
  return result;
}

const ratings = ["usable", "minor_edits", "rewrite"] as const;
type Review = {
  source: "pdf" | "website";
  proposed: Suggestions;
  // Null means rejected. Include only approved fields, never a pre-existing
  // profile value for a proposal the reviewer declined.
  approved: Suggestions | null;
  drafts: readonly (typeof ratings)[number][];
};

export function summarizeReviews(
  source: Review["source"],
  reviews: readonly Review[],
) {
  const rows = reviews.filter((item) => item.source === source);
  let accepted = 0;
  let unchanged = 0;
  let corrected = 0;
  let omitted = 0;
  let drafts = 0;
  let rewrites = 0;
  for (const row of rows) {
    const fields = Object.keys(row.proposed) as Field[];
    if (
      !fields.length ||
      fields.some(
        (key) => !Object.hasOwn(kitFields, key) || !row.proposed[key]?.trim(),
      )
    )
      throw new Error("Missing or invalid suggestions");
    if (
      !Array.isArray(row.drafts) ||
      row.drafts.some((rating) => !ratings.includes(rating))
    )
      throw new Error("Invalid draft rating");
    if (row.approved === null) {
      if (row.drafts.length) throw new Error("Drafts require approval");
      continue;
    }
    if (
      Object.keys(row.approved).some((key) => !Object.hasOwn(row.proposed, key))
    )
      throw new Error("Approved field was not proposed");
    if (!fields.some((key) => row.approved?.[key]?.trim()))
      throw new Error("Missing approved fields");
    accepted++;
    let edited = false;
    for (const key of fields) {
      if (!row.approved[key]?.trim()) omitted++;
      else if (row.approved[key] !== row.proposed[key]) corrected++;
      else continue;
      edited = true;
    }
    if (!edited) unchanged++;
    drafts += row.drafts.length;
    rewrites += row.drafts.filter((rating) => rating === "rewrite").length;
  }
  return {
    source,
    reviewed: rows.length,
    accepted,
    unchanged,
    acceptanceRate: rows.length ? accepted / rows.length : null,
    corrected,
    omitted,
    correctionsPerAcceptance: accepted ? corrected / accepted : null,
    drafts,
    rewrites,
    rewriteRate: drafts ? rewrites / drafts : null,
  };
}

type PdfAttempt =
  | { status: "unsupported" }
  | {
      status: "reviewed";
      candidates: PdfCandidates;
      approved: Suggestions | null;
      drafts: Review["drafts"];
    };

// Keep unsupported documents in the coverage denominator. Choosing one
// offered value resolves a conflict. Only a new value counts as a correction.
export function summarizePdfPilot(attempts: readonly PdfAttempt[]) {
  const reviews: Review[] = [];
  let conflicts = 0;
  for (const attempt of attempts) {
    if (attempt.status === "unsupported") continue;
    const { approved, drafts } = attempt;
    const proposed: Suggestions = {};
    for (const { field, options } of attempt.candidates) {
      if (
        !Object.hasOwn(kitFields, field) ||
        Object.hasOwn(proposed, field) ||
        !options.length ||
        options.some((value) => !value.trim()) ||
        new Set(options).size !== options.length
      )
        throw new Error("Invalid candidate set");
      if (options.length > 1) conflicts++;
      proposed[field] =
        options.find((value) => value === approved?.[field]) ?? options[0];
    }
    reviews.push({ source: "pdf", proposed, approved, drafts });
  }
  return {
    attempted: attempts.length,
    unsupported: attempts.length - reviews.length,
    conflicts,
    coverage: attempts.length ? reviews.length / attempts.length : null,
    ...summarizeReviews("pdf", reviews),
  };
}
