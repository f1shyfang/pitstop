/** Exact release identity accepted by the full synthetic quality gate. */
export const OUTBOUND_RELEASE_IDENTITY = Object.freeze({
  releaseVersion: "linkedin-outbound-en-v1",
  generationModel: "gpt-5.4-2026-03-05",
  reviewerModel: "gpt-5.4-2026-03-05",
  generatorVersion: "outbound-grounded-en-v12:2334886dae89331c5cb934ecee385a50",
  validatorVersion: "outbound-semantic-en-v7:249e94174d8271e259fbd2734bb4b44b",
  promptVersion: "outbound-grounded-en-v12",
  schemaVersion: "outbound-json-v2-exact-slots",
  settingsVersion: "outbound-bounded-no-tools-v3",
} as const);

/** Set true only after the pinned identity passes the complete release gate. */
export const OUTBOUND_RELEASE_VERIFIED = false;
