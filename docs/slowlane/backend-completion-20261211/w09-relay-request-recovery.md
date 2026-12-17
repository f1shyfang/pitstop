# Recovering a saved Planning conversation

Planning-P16 and P17 share two recovery problems. A saved question can be the only message when its request fails or is cancelled. A successful answer can also arrive after a chat history read has started. The client now reads the authorized request state and ordered messages separately.

## Cancellation and access

An acknowledgement can leave a request pending, running or unresolved. The UI reports cancellation only after the server returns a terminal cancellation. A lost response keeps the original cancellation key in memory for a deliberate retry, including when the question moves outside the most recent page. Neither a refresh nor a retry of cancellation submits another generation. The key is scoped to the current thread and session. A full reload or scope change uses authoritative reads and does not retain that in-memory key.

A forbidden or missing resource triggers a workspace membership check. For thread history and request status, the provider keeps the current screen when that check confirms the same identity, membership, workspace and role. This prevents an automatic reload from requesting the same unavailable record repeatedly. A later denial during a check causes a follow-up read. Replacement sessions, sign-out and current membership changes still invalidate the prior view.

A denied request hides its answer, stale status and cancellation controls. Returning through earlier pages, a failed recheck, a lower version or a conflicting response cannot restore them. A fresh authorized result can. Losing access to the chat itself withdraws the contents. Ordinary read failures can be retried without resending a message.

## Ordering

The client reads again from a successful question when the answer is absent, even if newer messages are visible. It uses the server cursor for filtered pages and offers a continuation. It merges by message ID in sequence order. An earlier poll cannot swallow a success that committed during the read. A later full history response causes a current-authority read for missing answers, without restoring filtered text from an older snapshot. A same-scope parent render preserves the draft and pending cancellation.

## Evidence

The [seven source hashes](evidence/w09-relay-request-recovery/source-sha256.json) cover `ac34221d14cbb2937dc7c0905bde3ac77b40f6ae` against `f71823ac7ccece529ecab9a63f873a161a571bfc`. Before the final history corrections, all seven files matched `5b11455253113438ee54b62f0c0192f95893b5ea`. The earlier `fdb193f5c17f737eda3f417b1d1bbc826d0bf8a7` predates the restored status request wait in `app.test.tsx`. The [log index](evidence/w09-relay-request-recovery/log-sha256.json) preserves the original failures, fixes and reruns.

- The first implementation reported a 202 as finished. Further checks reproduced a hidden history error, overlapping message and status reads, repeated permission checks, stale access, lost text and cancellation keys, and pagination across denied or restored answers. The earlier independent run passed 24 mounted checks with controlled identity and network responses.
- Route generation, TypeScript and scoped Biome passed. The updated 17-suite run passed 178 tests. One PostgreSQL-only case was skipped without its isolated selector. The separate store run passed all twelve tests, including the two-client lease case against its historical test schema. The existing personal chat library focus fixture emits a timer warning under JSDOM. Its trace is included.
- Integrating the workspace entry point exposed one extra read after a 403. A standalone rerun passed, but two controlled tests reproduced a queued timer after a denied read or cancellation. The panel now blocks those ticks synchronously. Both tests passed after the fix. Independent review passed 42 checks including repeated controls. The integrated shell run passed 200 tests in 17 suites. The shell logs document the reproduction and are separate from the seven source hashes.
- Both Pilot PostgreSQL suites passed using the 44-entry journal. The isolated checks returned the shared allocation to zero extra sessions and zero private schemas.

## Restored status request

An integration run with the later attachment picker passed all 193 assertions but failed with an unhandled rejection. The controlled reply could be rejected while old text was visible and before the replacement status request had subscribed. The test now waits for that exact request before returning the simulated 503. The denial, hidden content and original cancellation key assertions are unchanged.

On `5b11455253113438ee54b62f0c0192f95893b5ea`, all 40 shell tests passed. The wider run passed 178 tests in 17 files with the same database-only case excluded. Two four-file reruns against the integrated picker `aed86862accbb3c9b70da4af7f08210b1f5197ea` each passed 193 tests with a clean exit. Its separate PostgreSQL store run passed all 12 cases, including the historical lease control. These later runs are cross-checks and do not change which seven files this record covers.

This change covers the saved-thread UI and access recovery. It does not enable Relay execution, alter settlement, attach files, create a new sharing path or establish live browser or provider behavior.

## Integration with Radar history

Reapplying the 128-path change against `00c5276e1a69a4ffe98ebfacdc7bae83fde15e50` reproduced tree `a3715de221bfbeb2c0515bdde28185f7915bd7da`. The seven source files were byte-identical. On `e67b14e7c8c970b7ba7ee3216190a2632da22833`, route generation, TypeScript and scoped Biome passed. All 186 portable tests passed in 17 files. The database-only case was excluded from the portable run and executed in the separate 12-case store suite. Both Pilot source cases passed with the 46-entry journal. Both native runs left no extra database connections or private schemas. The access check is opt-in at the caller and does not change the default workspace refresh.

## Final history checks

Independent review on `7318441f47ae7d99d48b2ffe992488afd20a8a50` found an extra history read in one run. An ordinary rerun passed. Delivering a timer callback already queued before a denial reproduced four failures across request status, cancellation and thread access. The callback now checks the loaded conversation and current request states before making a read. Another eligible pending question can still be polled.

The paired history reads exposed two more failures. If the first read failed temporarily, a later denial from its companion could leave the previous answer and composer visible. Both reads now withdraw the conversation on a current denial. The retry control still appears after an ordinary failure. A late result from an older read cannot withdraw a newer successful reload. All five paired cases passed after the fix.

On `ac34221d14cbb2937dc7c0905bde3ac77b40f6ae`, type generation, TypeScript and scoped Biome passed. The 17 portable suites passed 196 tests with one database-only case excluded. The simulated focus timer warning remains. These changes affect the thread component and its mounted tests. The database implementation and the native cases described above are unchanged.
