# Publishing transport envelope — proposed bounded package

Planning: GPT-6.1 Sol medium continuation_planning, inspected accepted436b4775b479fdfb26d7c7ba09ba64203ee8b122, Publishing tree207cf2200e326e62e9e11493eb92ffb4c129a5c0. Status: independent PLAN review and root ratification required before source GO. No tests/provider calls or implementation claimed.

## Exact three-file scope

- apps/web/src/modules/publishing/infrastructure/transport.ts
- NEW apps/web/src/modules/publishing/infrastructure/transport.test.ts
- apps/web/src/modules/publishing/infrastructure/providers/providers.test.ts (existing generic network-error expectation becomes typed unknown; preserve sanitization)

Existing transport restarts timeout each call, raises subsecond budgets to one second, has no shared deadline/cancellation and generic network errors after possible mutation. Existing byte bounds and body timeout must remain.

## Contract proposed for ratification

Optional factory-scoped absolute deadlineAtMs and AbortSignal persist across all requests on an instance. Effective timeout is minimum of existing request cap and remaining envelope; remove the one-second floor. Reject invalid numeric options before fetch. Existing valid default behavior remains.

Already expired/cancelled envelopes make zero fetches and yield a distinct sanitized request-not-started error, proving nothing about earlier phases. Once fetch is invoked, timeout/cancellation/network failure/interrupted body consumption is ProviderRequestUnknownError, with no automatic retry or inference of remote absence. Both fetch and body reads must settle within budget even when injected work ignores cancellation. Abort/cancel underlying work without claiming remote effects stopped. No unbounded cleanup await or unhandled late promise rejection.

Preserve fixed hosts, manual redirects, YouTube308 behavior, authorization headers, response byte cap and secret redaction. Invalid URL/host/configuration and bounded explicit HTTP failures retain their existing distinct semantics; do not convert a pre-dispatch validation failure into remote uncertainty.

No provider phase/composition activation, runner orchestration, persisted settlement/financial authority, credentials, schema0013 or shared owner-port changes. This is a bounded seam, not an end-to-end runner deadline.

## Required offline evidence

Actual transport with controlled fetchers/streams and fake timers: preserved defaults/caps; subsecond timeout; two calls share one deadline and second receives remainder; expired/cancelled zero fetch; cancellation before headers/during stalled body; mutation network failure once and sanitized typed unknown; byte cap/redirect/host/YouTube308 controls; cleaned timers/listeners and late fetch/read rejection consumed. Exercise representative actual provider helpers with bounded transport, source unchanged.

After independent PLAN PASS/root GO, Luna high isolated branch/three-file implementation; independent Sol exact-source review; root executes transport/provider/OAuth protocol regressions and proper typecheck. No DB/native/provider credentials or real network. Original handoff3cd5073 and runtimebd7d68f remain evidence only; draft7837a3f is not imported. Actual runner, approval/confirmation/reschedule/cancel, credential/Creative/Billing capacity/terminal/calendar/provider acceptance remain open.
