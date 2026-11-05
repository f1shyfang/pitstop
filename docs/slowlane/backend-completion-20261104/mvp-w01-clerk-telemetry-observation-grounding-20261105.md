# W01 telemetry opt-out and safe origin observation — 2026-11-05

Source grounding only. No edits, env changes, application restart, browser/Clerk/DB/provider/network effects. Run02 remains FAIL; its foreign POST204 cannot be retrospectively identified from collapsed external-auth/auth-request labels.

## Installed supported configuration

Actual app dependency resolution (following installed package symlink): `@clerk/nextjs`7.9.19, its `@clerk/shared`4.41.0 and `@clerk/react`6.18.0. Public installed source:

- `apps/web/node_modules/@clerk/nextjs/dist/esm/utils/mergeNextClerkPropsWithEnv.js:41`: `telemetry` defaults to `{disabled: isTruthy(process.env.NEXT_PUBLIC_CLERK_TELEMETRY_DISABLED), debug: isTruthy(process.env.NEXT_PUBLIC_CLERK_TELEMETRY_DEBUG)}` unless explicit `props.telemetry` exists.
- `.../dist/esm/server/constants.js:24` derives server TELEMETRY_DISABLED from the same NEXT_PUBLIC flag; `.../dist/esm/server/createClerkClient.js:27` passes it in telemetry options to the Next server client.
- Actual `apps/web/src/app/layout.tsx` provides ClerkProvider routing props but no telemetry override. Therefore the supported fixed flag `NEXT_PUBLIC_CLERK_TELEMETRY_DISABLED=true` supplied to the owned Next process before startup reaches the SDK's browser configuration and Next server client. Setting only the later driver environment does not retroactively change an already compiled/running browser bundle.
- Actual app-resolved shared implementation is `node_modules/.pnpm/@clerk+shared@4.41.0_react-dom@19.3.1_react@19.3.1__react@19.3.1/node_modules/@clerk/shared/dist/_chunks/telemetry-DZp9OI1j.js`. Its collector has fixed default endpoint `https://clerk-telemetry.com`, POST `/v1/event` and `/v1/logs`, and disables when options.disabled is true or process.env.CLERK_TELEMETRY_DISABLED is truthy. It also checks navigator.webdriver in a browser. That extra condition reinforces that source presence cannot prove the unexpected run02 request was telemetry; loaded browser CDN code/version and initiator were not captured.
- Actual Next content-security-policy module lists the telemetry origin. CSP permission is not proof that a particular request occurred there.
- The separate reviewed tool environment's `@clerk/backend/dist/index.d.ts` supports `telemetry?: Pick<TelemetryCollectorOptions,'disabled'|'debug'|'samplingRate'>`. If desired, direct helper Backend clients can use supported `telemetry:{disabled:true}` at construction; this is distinct from actual browser config. No such edit was made here.

The current owned launcher `control.py:138–155` reconstructs a small environment and its Clerk key list omits NEXT_PUBLIC_CLERK_TELEMETRY_DISABLED and CLERK_TELEMETRY_DISABLED. It sets NEXT_TELEMETRY_DISABLED, which disables Next telemetry, not Clerk telemetry. Merely exporting the Clerk flag before this launcher will not propagate it. A reviewed amendment must set the fixed nonsecret flag in the isolated Next child launch environment (or explicitly allow only this boolean); it must not widen the two-key private credential loader or load another full env file. Preserve source/config pins and use a fresh isolated run. No product-wide default change is necessary to verify this test fixture.

## Narrow observation without a waiver

Classify at request dispatch before discarding URL data. Preserve current method, owned context/surface, actual status and finished/failed events. Add only closed labels derived by exact matching, for example:

- `owned-app`: exact owned origin; existing allowed app/bootstrap/auth paths still checked individually.
- `expected-clerk-frontend`: exact derived frontend origin, no suffix wildcard substitution.
- `clerk-telemetry-event` / `clerk-telemetry-logs`: exact HTTPS origin `https://clerk-telemetry.com`, no credentials/nondefault port, exact `/v1/event` or `/v1/logs` respectively.
- `unexpected-external`: everything else, including lookalike/subdomain origins, changed scheme/port/path.

These are observational labels only. The two telemetry labels must still trigger the current unexpected-external gate until an independently reviewed behavior change explicitly authorizes otherwise. In particular, status204,2xx completion or a telemetry-looking label does not authorize signup continuation or cleanup. Prefer supported opt-out to sending optional telemetry and then ignoring it.

Do not persist arbitrary URL, query, fragment, request body, headers, DOM text, email or tokens. Raw unknown hostname/path can themselves contain identifiers; retain only closed recognized hostname/path categories and optionally a cryptographic fingerprint of origin+pathname for correlation, not arbitrary strings. Recognized public telemetry origin/path may be represented by the static enum, so the next occurrence can be conclusively classified without exposing user-specific frontend names. A classification failure is `unexpected-external`, never a fallback auth match. Pure tests should cover expected frontend, exact telemetry endpoint, lookalike host, nondefault port, alternate scheme, extra path, and all query/body exclusion; no live request is needed to test classification.

Run02 exact-origin conclusion remains **unknown**. No new classification can recover discarded evidence or convert that failed run into passed verification. Root owns its exact known-user cleanup; organization create was never invoked according to the saved branded barrier failure and source order documented in `/tmp/mvp-w01-run02-external-mutation-diagnosis-20261105.md`.
