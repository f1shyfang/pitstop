# Frozen evaluation inventory

Version: `linkedin-outbound-en-2026-10-26-v1`. Synthetic cases were frozen before provider/model/prompt tuning. `fixtures.ts` defines 30 generation contexts (five per required category), their forbidden inferences, outcome, tone, expected findings, and explicit conflict resolutions. It also defines 40 edited-message validation cases (20 invalid and 20 valid) and the two-reviewer scoring rubric.

Status: **not executed**. Inventory tests establish fixture coverage, not model quality or implementation acceptance.

Before generation, the five unresolved conflict fixtures must block provider submission. Apply each frozen explicit resolution and keep all hypotheses out of factual evidence. These preflight checks do not count toward generation totals. Run each resolved/clear fixture in both modes three independently requested times under release configuration and normal admission limits: 180 runs and 540 candidates. Record all attempts and failures. Two independent reviewers must score every candidate; preserve disagreements and adjudications. Apply the authoritative PRD's per-mode thresholds without discarding failed runs.

Run each edited-message fixture in three fresh isolated resource identities: 120 distinct validation jobs/provider invocations. Keep fixture text, context and release settings unchanged; only resource identity differs. Cache hits or attachments are not independent trials. Test concurrent same-identity attachment and persisted pass/block cache reuse separately, without bypassing caching, billing rules or admission limits.

Evidence must identify source commit, fixture version/digest, release model, prompt, schema, deterministic policy, validator/settings versions, job/attempt/provider invocation IDs, terminal failures, per-candidate scores and adjudication. Use only isolated synthetic data. Do not store secrets, production context, or prospect data here. Evaluation output must not be represented as production integration evidence. Release-version changes require the complete gate rerun defined in the PRD.
