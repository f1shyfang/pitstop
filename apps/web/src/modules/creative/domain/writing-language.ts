export const studioLanguages = {
  en: "English",
  es: "Spanish",
  fr: "French",
  de: "German",
} as const;
export type StudioLanguage = keyof typeof studioLanguages;
export type WritingLanguage =
  | { source: "workspace"; code: StudioLanguage; version: number }
  | { source: "explicit"; code: StudioLanguage };

export function isStudioLanguage(value: unknown): value is StudioLanguage {
  return typeof value === "string" && Object.hasOwn(studioLanguages, value);
}
