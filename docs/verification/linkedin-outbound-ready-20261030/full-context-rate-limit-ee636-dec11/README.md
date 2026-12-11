# Full cohort stopped by provider spend limit

The fresh full run pinned to ee636ad26c720a9aa18bbe40384c2ee92759c037 failed during context preparation, before generating candidate text. Outbound source SHA-256 is 2da6f68f6b12b14de0fe244a58d8a38d24b44bf35c1cb99d214bbe2a43eaa58d; generator v24 and reviewer v10 are unchanged.

Ten context reviews completed successfully with ten unique real response IDs. The proof-1 context job exhausted three actual failed attempts, each MODEL_RATE_LIMITED. The original raw artifact retains all attempts and five conflict pre-admission proofs. There were zero generation operations, zero candidate texts and zero validation trials. The empty factual A ledger explicitly leaves its entire assigned range unreviewed. No candidate grading or release acceptance is claimed.

A separate, root-authorized minimal 64-token capacity probe returned HTTP 429, insufficient_quota / api_key_spend_limit_exceeded, with no response ID. Its exact report and script are preserved. Account-specific management URLs in the original report are intentionally omitted here; the report itself remains byte-identical. No additional provider calls were made by this archive or native audit.

The read-only native snapshot verifies the owned local PostgreSQL cluster on port 55426, data directory /Users/mf/.codex/verification/linkedin-outbound/pg-data, isolated schema outbound_eval_1424289597f0494e874177518707c155. All eleven jobs are terminal (ten succeeded, one failed), with thirteen attempts (ten succeeded, three failed), zero unfinished jobs and zero billing obligations. No recovery runner or SQL state mutation was necessary.

The tar archive contains exact original evidence bytes. Its manifest records each member size and hash; every member was reopened, byte-compared and parsed when JSON. Environment files were not read during packaging, and a static secret-pattern scan found no secret values. All provider errors and negative evidence are retained. This is a negative historical archive, not an accepted cohort or a successful full release gate.
