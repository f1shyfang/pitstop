import { z } from "zod";

export const brandFieldKeys = [
  "name",
  "whatYouDo",
  "country",
  "whatYouSell",
  "pricePoint",
  "whyChooseYou",
  "whoBuys",
  "niche",
  "reviews",
  "figures",
  "stockAndDates",
  "logo",
  "colours",
  "otherLinks",
  "assets",
] as const;

export type BrandFieldKey = (typeof brandFieldKeys)[number];
export type Provenance = {
  source: "user" | "extraction";
  actorId?: string;
  jobId?: string;
  sourceUrl?: string;
  retrievedAt?: string;
};
export type KnowledgeField = { value: string; provenance: Provenance };
export type SellingMode = "products" | "service";
export type BrandExtractionSuggestion = {
  id: string;
  field: "name" | "whatYouDo";
  value: string;
  sourceUrl: string;
  retrievedAt: string;
};

export type BrandProfile = {
  workspaceId: string;
  revision: number;
  website: KnowledgeField | null;
  fields: Partial<Record<BrandFieldKey, KnowledgeField>>;
  sellingMode: SellingMode;
  serviceDescription: KnowledgeField | null;
  pronunciation: {
    text: KnowledgeField | null;
    audio: { assetId: string; version: string } | null;
    confirmedFingerprint: string | null;
    confirmedBy: string | null;
    confirmedAt: string | null;
  };
  rules: BrandRule[];
  promotion: Promotion | null;
  products: Product[];
  updatedAt: string | null;
};

export type BrandRule = {
  id: string;
  kind: "do" | "dont";
  text: string;
  normalizedText: string;
  ordinal: number;
};

export type Promotion = { text: string; lastDay: string | null };
export type Product = {
  id: string;
  name: string;
  description: string;
  priceDisplay: string;
  archivedAt: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
};

export const fieldLimits: Record<BrandFieldKey, number> = {
  name: 200,
  whatYouDo: 4000,
  country: 100,
  whatYouSell: 4000,
  pricePoint: 4000,
  whyChooseYou: 4000,
  whoBuys: 4000,
  niche: 4000,
  reviews: 4000,
  figures: 4000,
  stockAndDates: 4000,
  logo: 4000,
  colours: 4000,
  otherLinks: 4000,
  assets: 4000,
};

const provenanceSchema = z
  .object({
    source: z.enum(["user", "extraction"]),
    actorId: z.string().uuid().optional(),
    jobId: z.string().uuid().optional(),
    sourceUrl: z.string().url().max(2048).optional(),
    retrievedAt: z.string().datetime().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.source === "extraction" &&
      (!value.jobId || !value.sourceUrl || !value.retrievedAt)
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "Extraction provenance requires job, source URL and retrieval time.",
      });
    }
  });

export const knowledgeFieldSchema = z
  .object({ value: z.string().max(8000), provenance: provenanceSchema })
  .strict();

export function normalizeRule(text: string): {
  text: string;
  normalizedText: string;
} {
  const displayText = text.trim();
  return {
    text: displayText,
    normalizedText: displayText
      .normalize("NFC")
      .replace(/\s+/gu, " ")
      .toLowerCase(),
  };
}

export function pronunciationFingerprint(
  text: string,
  audio: { assetId: string; version: string } | null,
): string {
  return JSON.stringify([text, audio?.assetId ?? null, audio?.version ?? null]);
}

export function savePronunciation(
  _current: BrandProfile["pronunciation"],
  actorId: string,
  text: string,
  audio: { assetId: string; version: string } | null,
): BrandProfile["pronunciation"] {
  return {
    text: { value: text.trim(), provenance: { source: "user", actorId } },
    audio,
    confirmedFingerprint: null,
    confirmedBy: null,
    confirmedAt: null,
  };
}

export function invalidatePronunciationConfirmation(
  current: BrandProfile["pronunciation"],
): BrandProfile["pronunciation"] {
  return {
    ...current,
    confirmedFingerprint: null,
    confirmedBy: null,
    confirmedAt: null,
  };
}

export function confirmPronunciation(
  current: BrandProfile["pronunciation"],
  actorId: string,
  confirmedAt: string,
): BrandProfile["pronunciation"] {
  if (!current.text)
    throw new TypeError("Save pronunciation text before confirming it.");
  return {
    ...current,
    confirmedFingerprint: pronunciationFingerprint(
      current.text.value,
      current.audio,
    ),
    confirmedBy: actorId,
    confirmedAt,
  };
}

export function isValidCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function validateWebsite(value: string): string {
  const url = new URL(value);
  if (
    !new Set(["http:", "https:"]).has(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new TypeError(
      "Website must be a public HTTP or HTTPS URL without embedded credentials.",
    );
  }
  const port = url.port
    ? Number(url.port)
    : url.protocol === "https:"
      ? 443
      : 80;
  if (port !== 80 && port !== 443)
    throw new TypeError("Website may use only the default HTTP or HTTPS port.");
  return url.toString();
}

export function createEmptyProfile(workspaceId: string): BrandProfile {
  return {
    workspaceId,
    revision: 0,
    website: null,
    fields: {},
    sellingMode: "products",
    serviceDescription: null,
    pronunciation: {
      text: null,
      audio: null,
      confirmedFingerprint: null,
      confirmedBy: null,
      confirmedAt: null,
    },
    rules: [],
    promotion: null,
    products: [],
    updatedAt: null,
  };
}

export type ProfilePatch = Partial<Record<BrandFieldKey, string>> & {
  website?: string | null;
  sellingMode?: SellingMode;
  serviceDescription?: string | null;
};

