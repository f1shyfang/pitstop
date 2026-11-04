/** Exact release identity accepted by the full synthetic quality gate. */
export const OUTBOUND_RELEASE_IDENTITY = Object.freeze({
  releaseVersion: "linkedin-outbound-en-v1",
  generationModel: "gpt-5.4-2026-03-05",
  reviewerModel: "gpt-5.4-2026-03-05",
  generatorVersion: "outbound-grounded-en-v13:0076f1ef71024bddb3eeaf619ed924d8",
  validatorVersion: "outbound-semantic-en-v7:53048244aa9b0295709648d850bb37c0",
  promptVersion: "outbound-grounded-en-v13",
  schemaVersion: "outbound-json-v2-exact-slots",
  settingsVersion: "outbound-bounded-no-tools-v4",
} as const);

/** Set true only after the pinned identity passes the complete release gate. */
export const OUTBOUND_RELEASE_VERIFIED = false;
