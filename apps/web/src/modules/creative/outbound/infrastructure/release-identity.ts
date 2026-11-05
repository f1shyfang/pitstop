/** Exact release identity accepted by the full synthetic quality gate. */
export const OUTBOUND_RELEASE_IDENTITY = Object.freeze({
  releaseVersion: "linkedin-outbound-en-v1",
  generationModel: "gpt-5.4-2026-03-05",
  reviewerModel: "gpt-5.4-2026-03-05",
  generatorVersion: "outbound-grounded-en-v15:e548ef2ad8cd8f9f87fe6bfaae8caef8",
  validatorVersion: "outbound-semantic-en-v9:a42b8c0ce2fd876254e211b6dffa7f56",
  promptVersion: "outbound-grounded-en-v15",
  schemaVersion: "outbound-json-v2-exact-slots",
  settingsVersion: "outbound-bounded-no-tools-v4",
} as const);

/** Set true only after the pinned identity passes the complete release gate. */
export const OUTBOUND_RELEASE_VERIFIED = false;
