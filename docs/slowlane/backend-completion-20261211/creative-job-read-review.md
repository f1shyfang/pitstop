# Independent source review — current job output authorization

11 December 2026. Read-only review in the Creative checkout, after B's explicit frozen-ready signal. No edits, tests, database or provider effects were executed in this review. Verdict: **SOURCE PASS for the bounded fresh-read fix; no material finding.** Mounted native acceptance remains separately owned by C.

## Reviewed boundary

`postgres-generation-repository.ts:getJobForWorkspace` derives `output_read_allowed` in the actual workspace-bound SQL query. It is not a request field, saved manifest flag, or permissive fallback. The query still scopes the job and quote to the current Identity-supplied workspace/original actor/job. Actual GETJob calls it inside sharedCreativeIdentity.withWorkspaceRead; that wrapper takes the current membership/workspace transaction and workspace lock.

The SQL permission requires a nonempty manifest-object array, **no immutable deletion admission for the source job**, and every manifest object to match a current exact tenant media row. It rejects missing/non-object/foreign entries, wrong source job, non-ready/non-committed/incomplete media, missing signed storage version, or mismatching object key, signed object version, checksum, measured bytes or MIME. It uses text comparison for manifest asset ID rather than casting arbitrary JSON to UUID. The raw admission EXISTS blocks output issuance even if a row were still projected ready; it does not depend on a possibly false/transitional `is_bound` predicate.

`toJob` maps only literal SQL true to `outputReadAllowed:true`. `generation-jobs.ts:issueJobOutputs` requires that literal true in addition to original output_verified/captured history, manifest and configured materializer. Undefined/false therefore returns[] **before** materializer.issueRead or storage read/signing. The existing GET response remains200 with outputs[] while preserving original job execution/settlement history; it does not expose the internal boolean. The only normal production caller of issueJobOutputs is the GETJob handler.

The manifest's immutable signed **object version** is checked exactly. It does not carry the separately mutable media-row version; no invented version field was added to captured proof/history. Admission is independently denied by raw receipt existence, and archive/status currentness is independently checked.

## Storage placement and cutoff

No handler change was made. Storage/signing remains outside the Identity AppTx, consistent with existing no-network-under-DB-lock behavior. The authorization cutoff is the current media read under the shared workspace lock. A fresh GET after committed admission reads false and performs zero output I/O. A GET already authorized before admission may complete its bounded existing read/signing afterward. This is explicitly documented/tested preauthorized-read behavior, not a new fresh post-admission grant or remote recall of already issued bytes/URLs. Review does not claim cancellation of an already authorized request or already delivered browser content.

## Paired evidence inspected (not independently re-executed)

`postgres-generation-repository.cleanup.pglite.test.ts:175–292` runs actual repository SQL through PGlite and the actual generation service. It proves ready issuance, admission+archive→[] with no additional signer call, original captured history/manifest retained, explicit preauthorized cutoff, and zero signer calls for archived-only, admitted-but-ready, wrong signed object version and foreign-tenant asset cases. These are behavioral cases rather than a mirrored boolean implementation. B reports recorded5-failure RED→GREEN and52 targeted passes across3 suites; this review does not relabel those author executions as independent native passes.

C's already recorded mounted RED (DELETE202 followed by GETJob500 plus one output-storage call) must turn into actual GET200/outputs[] with zero additional storage calls on this exact source. That pending native evidence is a validation boundary, not an identified source defect.

## Final SHA256, rechecked unchanged after review

- `application/generation-jobs.ts`: `cd1d406dfa0e07e67a55395539abb1a346ee0dcce4ea6d147adcf810c16dbd3d`
- `infrastructure/postgres-generation-repository.ts`: `d7f3325abeed6c71dca9c2e0c75e0775c2299e85216de1c7037a67f7adf6a3dc`
- `infrastructure/postgres-generation-repository.cleanup.pglite.test.ts`: `59d5580204555be66ee156f42e7579dcf78df5edfed471287ffc58a99d7ecd3e`

The existing generation handler has no diff. No schema, captured proof, action settlement or allowance change is part of this read fix.
