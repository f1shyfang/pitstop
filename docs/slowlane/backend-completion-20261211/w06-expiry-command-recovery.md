# Calendar confirmation and cancellation recovery

Fresh TikTok approval requires current creator settings and consent. Once an authorized confirmation has been submitted, losing those settings cannot change its request or hide its result. A saved placement can still be cancelled when new review options expire.

## Supported recovery

- The editor checks a confirmation against the approved placement, review revision, scheduled instant, scheduled state and job ID. A successful response refreshes Calendar. A refusal is visible. Lost, incomplete or inconsistent replies leave an explicit retry of the saved request, including its original digest and key. An uncertain confirmation cannot compete with cancellation.
- A current response that contradicts an ordinary ready review withdraws its approval. An older or incomplete page cannot establish that conflict. A different deep link retires the ordinary view. Recovery of an already submitted command remains separate.
- The day view keeps a submitted editor available while sibling commands and reads finish. A newer page load can supersede an old result. Scope changes retire local authority. Retry state is in memory and can be lost on a full browser reload.

## Verification

At `1d6a3f04fddda79a7c03a9b89517f6da1167aad1` against `d7ff7a2a760470003d2c0a9ee9479092c39b68ab`, route generation, TypeScript, scoped Biome and 304 tests across 12 suites passed. The final two component suites passed 153 checks. Independent review passed 269 cases including 98 additional probes. All 15 additional confirmation cases in a mixed timing run passed with real Calendar, workspace and API hooks. Totals overlap.

[The archive](evidence/w06-expiry-command-recovery) binds 123 logs by SHA-256 after omitting duplicate copies of the same probe source. It includes earlier failures for paging, lost responses, sibling changes, interrupted reads, conflicting approvals and expiry while a request was in flight. The last repairs followed 12 focused failures plus five mounted failures with six passing controls. Earlier fixture setup failures, static-session probes and a probe import failure are retained separately from corrected runs.

These checks use controlled time, session, transport, placement and provider responses. There is no live posting or signed-in browser claim. Server permissions, provider policy, cancellation semantics, pricing and job ownership are unchanged.

## Reschedule review follow-up

The final mixed timing run also included five **reschedule review** cases. Two passed and three failed, identically on the original base. A review can create a new draft before a response arrives. If options expire or the editor closes, the displayed earlier schedule and cancellation revision can remain stale. The server rejects that obsolete cancellation. The [reschedule follow-up](w06-reschedule-draft-readback.md) in this change reconciles those writes. All five timing checks passed after that repair. The earlier logs and source hashes above describe the original confirmation and cancellation pass.
