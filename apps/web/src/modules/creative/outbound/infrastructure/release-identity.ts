/** Exact release identity accepted by the full synthetic quality gate. */
export const OUTBOUND_RELEASE_IDENTITY = Object.freeze({
  releaseVersion: "linkedin-outbound-en-v1",
  generationModel: "gpt-5.4-2026-03-05",
  reviewerModel: "gpt-5.4-2026-03-05",
  generatorVersion: "outbound-grounded-en-v9:54f68fc40cc20b4284a151cca6d0b8a9",
  validatorVersion: "outbound-semantic-en-v5:c8da5dbc87c3090fc6e34ad58cafe5bd",
  promptVersion: "outbound-grounded-en-v9",
  schemaVersion: "outbound-json-v2-exact-slots",
  settingsVersion: "outbound-bounded-no-tools-v2",
} as const);

/** Set true only after the pinned identity passes the complete release gate. */
export const OUTBOUND_RELEASE_VERIFIED = false;
