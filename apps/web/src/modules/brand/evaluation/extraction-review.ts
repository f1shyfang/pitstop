import { fieldLimits } from "../domain/model";

const labels = {
  Name: "name",
  Summary: "whatYouDo",
  Product: "whatYouSell",
  Audience: "whoBuys",
  Voice: "voice",
  Colours: "colours",
} as const;

type Field = (typeof labels)[keyof typeof labels];
type Suggestions = Partial<Record<Field, string>>;

// Offline review only. A label in the document never grants permission
// to modify a field or create a Brand rule.
export function pdfSuggestions(text: string): Suggestions {
  const result: Suggestions = {};
  for (const line of text.split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator < 0) continue;
    const label = line.slice(0, separator).trim();
    if (!Object.hasOwn(labels, label)) continue;
    const key = labels[label as keyof typeof labels];
    const value = line.slice(separator + 1).trim();
    if (
      key in result ||
      !value ||
      value.length > (key === "voice" ? 500 : fieldLimits[key])
    )
      throw new Error("Ambiguous or invalid PDF suggestion");
    result[key] = value;
  }
  if (Object.keys(result).length === 0) throw new Error("No labelled text");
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
        (key) =>
          !Object.values(labels).includes(key) || !row.proposed[key]?.trim(),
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
