import { PlanningError } from "./contracts";

export const preferenceChoices = {
  people: ["anyone", "women", "men"],
  businessName: ["never", "sometimes", "always"],
  influencers: ["never", "sometimes", "often"],
  captionStyle: ["classic", "outline", "yellow_pop", "headline", "off"],
  textStyles: [
    "tiktok_classic",
    "bold_impact",
    "snapchat",
    "white_box",
    "yellow_pop",
    "clean_karaoke",
    "script_playful",
  ],
  places: [
    "tiktok_direct",
    "tiktok_inbox",
    "instagram",
    "youtube",
    "warmed_tiktok",
    "warmed_instagram",
    "linkedin",
  ],
} as const;

export type PlanningPreferences = {
  people: (typeof preferenceChoices.people)[number];
  businessName: (typeof preferenceChoices.businessName)[number];
  influencers: (typeof preferenceChoices.influencers)[number];
  captionStyle: (typeof preferenceChoices.captionStyle)[number];
  textStyles: (typeof preferenceChoices.textStyles)[number][];
  tiktokAiLabel: boolean;
  warmedAdLabel: boolean;
};

export type RelayPolicyPlace = (typeof preferenceChoices.places)[number];

export function validatePreferences(
  input: Record<string, unknown>,
): Partial<PlanningPreferences> {
  const allowed = [
    "people",
    "businessName",
    "influencers",
    "captionStyle",
    "textStyles",
    "tiktokAiLabel",
    "warmedAdLabel",
  ];
  if (Object.keys(input).some((key) => !allowed.includes(key)))
    throw new PlanningError("INVALID_INPUT", "Unknown post preference.", 422);
  const result: Partial<PlanningPreferences> = {};
  for (const key of [
    "people",
    "businessName",
    "influencers",
    "captionStyle",
  ] as const) {
    const value = input[key];
    if (value === undefined) continue;
    if (!(preferenceChoices[key] as readonly unknown[]).includes(value))
      throw new PlanningError(
        "INVALID_INPUT",
        `Invalid ${key} preference.`,
        422,
        { [key]: ["Choose one of the available options."] },
      );
    if (key === "people")
      result.people = value as PlanningPreferences["people"];
    else if (key === "businessName")
      result.businessName = value as PlanningPreferences["businessName"];
    else if (key === "influencers")
      result.influencers = value as PlanningPreferences["influencers"];
    else result.captionStyle = value as PlanningPreferences["captionStyle"];
  }
  if (input.textStyles !== undefined) {
    const styles = input.textStyles;
    if (
      !Array.isArray(styles) ||
      styles.length > 7 ||
      new Set(styles).size !== styles.length ||
      styles.some(
        (style) => !preferenceChoices.textStyles.includes(style as never),
      )
    ) {
      throw new PlanningError(
        "INVALID_INPUT",
        "Text styles must be a unique list of at most seven supported styles.",
        422,
        { textStyles: ["Choose up to seven unique styles."] },
      );
    }
    result.textStyles = styles as PlanningPreferences["textStyles"];
  }
  for (const key of ["tiktokAiLabel", "warmedAdLabel"] as const) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "boolean")
      throw new PlanningError(
        "INVALID_INPUT",
        `${key} must be true or false.`,
        422,
        { [key]: ["Choose on or off."] },
      );
    result[key] = input[key];
  }
  return result;
}

export function validateRelayPolicy(input: Record<string, unknown>): {
  enabled: boolean;
  dailyLimit: number;
} {
  if (
    Object.keys(input).some(
      (key) => !["enabled", "dailyLimit", "expectedVersion"].includes(key),
    )
  )
    throw new PlanningError(
      "INVALID_INPUT",
      "Unknown Relay policy field.",
      422,
    );
  if (typeof input.enabled !== "boolean")
    throw new PlanningError(
      "INVALID_INPUT",
      "enabled must be true or false.",
      422,
    );
  if (
    !Number.isInteger(input.dailyLimit) ||
    Number(input.dailyLimit) < 1 ||
    Number(input.dailyLimit) > 10
  ) {
    throw new PlanningError(
      "INVALID_INPUT",
      "Daily limit must be between 1 and 10.",
      422,
      { dailyLimit: ["Choose a whole number from 1 to 10."] },
    );
  }
  return { enabled: input.enabled, dailyLimit: Number(input.dailyLimit) };
}
