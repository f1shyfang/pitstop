// This explicit refusal is returned only when the Publishing readiness check
// ends the write before a preference is committed. Other 503s remain uncertain.
export const policyCompatibilityRefusal =
  "Publishing cannot currently verify this place. The preference is unchanged.";
