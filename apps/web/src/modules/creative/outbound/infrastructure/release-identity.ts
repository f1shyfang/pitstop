/** Exact release identity accepted by the full synthetic quality gate. */
export const OUTBOUND_RELEASE_IDENTITY = Object.freeze({
  releaseVersion: "linkedin-outbound-en-v1",
  generationModel: "gpt-5.4-2026-03-05",
  reviewerModel: "gpt-5.4-2026-03-05",
  generatorVersion: "outbound-grounded-en-v17:d3dadb16b3765f58cdbe10d7bd77bc4c",
  validatorVersion: "outbound-semantic-en-v9:e00ce734c63d8090a4de0f42a3785a1f",
  promptVersion: "outbound-grounded-en-v17",
  schemaVersion: "outbound-json-v2-exact-slots",
  settingsVersion: "outbound-bounded-no-tools-v4",
} as const);

/** Set true only after the pinned identity passes the complete release gate. */
export const OUTBOUND_RELEASE_VERIFIED = false;
