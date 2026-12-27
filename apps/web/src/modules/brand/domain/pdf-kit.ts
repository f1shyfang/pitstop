import { fieldLimits } from "./model";

export const pdfLimit = 2 * 1024 * 1024;
export const kitFields = {
  name: "Brand name",
  whatYouDo: "Summary",
  whatYouSell: "Product",
  whoBuys: "Audience",
  colours: "Colours",
  voice: "Voice",
} as const;
export type KitField = keyof typeof kitFields;
export type PdfCandidates = { field: KitField; options: string[] }[];
export type KitSelection = Partial<Record<KitField, string>>;
export const kitLimit = (field: KitField) =>
  field === "voice" ? 500 : fieldLimits[field];

const headings = new Map<string, KitField>([
  ["brand name", "name"],
  ["name", "name"],
  ["company", "name"],
  ["summary", "whatYouDo"],
  ["what we do", "whatYouDo"],
  ["product", "whatYouSell"],
  ["products", "whatYouSell"],
  ["audience", "whoBuys"],
  ["target audience", "whoBuys"],
  ["voice", "voice"],
  ["tone of voice", "voice"],
  ["colours", "colours"],
  ["colors", "colours"],
  ["colour palette", "colours"],
  ["color palette", "colours"],
]);

// Only complete, labelled lines become suggestions. Preserve distinct values
// for review instead of selecting the latest claim from conflicting pages.
export function pdfCandidates(text: string): PdfCandidates {
  const options = new Map<KitField, Set<string>>();
  for (const raw of text.split(/[\r\n\f]/u)) {
    const separator = raw.indexOf(":");
    if (separator < 0) continue;
    const label = raw
      .slice(0, separator)
      .trim()
      .toLowerCase()
      .replace(/\s+/gu, " ");
    const key = headings.get(label);
    if (!key) continue;
    const value = raw.slice(separator + 1).trim();
    if (
      !value ||
      value.length > kitLimit(key) ||
      /[\p{Cc}\p{Cf}\uFFFD]/u.test(value)
    )
      throw new Error("Invalid PDF field");
    const values = options.get(key) ?? new Set<string>();
    values.add(value);
    if (values.size > 5) throw new Error("Too many conflicting values");
    options.set(key, values);
  }
  if (!options.size) throw new Error("No labelled text");
  return Array.from(options, ([field, values]) => ({
    field,
    options: [...values],
  }));
}
