# W01 run08 revocation UI diagnosis — read-only

Source: recovery checkout HEAD `1515478115351d3ba57798e5335e8b40844c0b39`. Evidence: `/tmp/mvp-w01-session-bootstrap-browser-20261105/run-08/identity-session-bootstrap-result.json`, `next.log`, `driver.log`, retained lifecycle ledger. No source edits or app/browser/auth/DB effects were performed. Cleanup remains root-owned; this report does not certify its completion.

## Observed outcome and limits

Run08 remains FAIL. Actual UI signup-A and observed repeat signup-A passed. The helper recorded an exact owned-session revocation. The retained API timeline has **43 total samples: 42 HTTP 200, then HTTP 401 at 43,337 ms**. This proves bounded API denial; it does not prove complete signed-out UI acceptance.

Failure is `failedStage: revoke-A`, `UNCLASSIFIED_FAILURE`. There is no `revocationUi`, no revoked-A snapshot, and no failure-time completion probe. `authCompletionStep: workspace-heading` belongs to earlier successful finishAuth and cannot locate this failure.

Immediately following API denial the actual helper awaits (around lines 1872 onward): page reload; Clerk loaded with no user and no session; a resolved sign-in surface; absence of the Your workspaces heading. Only after all four succeed does it set revocationUi. Any of these raw awaits can account for the recorded failure. Current evidence cannot choose among them or justify a behavioral fix.

The private Next log exposes a safe exception category **TypeError / failed-fetch**. It has no useful adjacent stack frames or recognized connection error code. This is supporting evidence of an error, not an attribution to a particular browser action, origin, or Clerk state. Raw error text, URLs, identifiers, and bodies are deliberately omitted.

The result retains one unexpected app mutation, five unexpected external mutations, and seven surface-observer-loss reasons. The latter are compatible with failure cleanup closing contexts while closure was not yet permitted, but they do not establish the original failure cause. All unknowns remain blocking; no retrospective waiver is made.

## Installed Next grounding

Installed Next is 16.4.2. `apps/web/node_modules/next/dist/next-devtools/shared/stack-frame.js` constructs a POST to the exact `/__nextjs_original-stack-frames` path with frames and server/edge/app-directory flags and consumes mapped code frames. The installed `next/dist/server/dev/middleware-webpack.js` exact-path handler permits POST, parses those fields, maps against compiler stats, and returns JSON. This is the development error-overlay source-mapping endpoint. The launch-editor route is a separate handler and is not evidence for this request.

Root independently identified the retained unknown app request as this exact path with HTTP 200 and finished observation. Source semantics explain why an error overlay can produce that request; they do not identify the triggering UI error. Any future narrow ledger classification should bind the exact owned origin, path, method, schema/purpose, and observed completion. No broad dev-path or status exemption is proposed, and the existing run remains unchanged.

## Sentry attribution remains unresolved

Root identified five finished HTTP-200 POST requests to `https://o449981.ingest.us.sentry.io`, all with pathname SHA-256 `91979d161c06e532ebd589c37ab17ffe72dd662d5016e4780a21eda5270eaf5c`. Their occurrence is established; their producing SDK and exact endpoint contract are not.

Read-only installed-source searches found no matching DSN/Sentry string in the installed Clerk packages (@clerk/nextjs 7.9.19, backend 3.26.1, react 6.18.0, shared 4.41.0). The public Clerk repository tree and public clerk-js 6.41.0 package were also inspected without executing or installing package code; no matching DSN was found in that package. This package inspection is NOT proof of the runtime-loaded SDK version or attribution. The app dynamically loads Clerk browser code; the retained Protect SDK version alone does not bind every loaded bundle.

The existing helper already requests `telemetry: { disabled: true }`. There is insufficient evidence that this controls the observed Sentry transport; no additional supported optout is established. Do not conflate Clerk telemetry with error reporting or disable security controls. No requests to Sentry were made during diagnosis. Next evidence needed is the exact observed browser bundle URL/version and its independently retained source/hash, or an initiator stack captured under an authorized later diagnostic run. Until then the five external mutations remain unknown, without suffix/status exemptions.

## Minimal diagnostic repair proposal (not implemented)

Add a closed phase-specific revocation step field, durably persisted before each relevant await: `revocation-reload`, `revocation-clerk-signed-out`, `revocation-sign-in-surface`, `revocation-workspace-heading-absent`. Keep this separate from the successful finishAuth step so old state cannot masquerade as the failure location. Cover subsequent return-A and B direct UI awaits similarly if the diagnostic repair owns the remaining-phase boundary; do not leave another unlabelled reload/poll gap.

Catch the failure before contexts close and run a bounded two-second read-only probe using the existing safe probe infrastructure. Retain only closed booleans/enums: Clerk loaded, userPresent, sessionPresent, sanitized sessionStatus/currentTask, subjectMatches against the known actor, exact recorded-organization-choice count, sanitized route category, sign-in textbox/heading visibility, and workspace-heading count bucket. Explicit user/session presence is needed because subject mismatch plus missing session status alone does not prove both are absent. Do not retain arbitrary page text, raw locator errors, URLs, bodies, email, tokens, or SDK error messages.

Preserve the original failure step and error classification when the probe times out, rejects, or persistence fails. Clear stale probes on phase entry. Prevent late probe completion from mutating retained evidence; keep existing tracked-read draining behavior. Durable diagnostic writes must precede the next UI/auth mutation. Do not add reload retries, forced signout, refresh, navigation changes, weaker predicates, or request waivers.

Pure tests should inject rejection at each actual await boundary and verify exact retained step, persist-before-action order, original-error preservation despite probe/persist failure, timeout/late-resolution safety, closed allowlists, sensitive sentinel exclusion, and successful unchanged operation ordering. These diagnostics would make the next failure actionable; they do not convert run08 to PASS.
