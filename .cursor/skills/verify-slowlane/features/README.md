# Slowlane verification map

This index is the maintained user-journey inventory. Read the matching file before driving. Launch an isolated instance and pass Doctor as described in [the skill](../SKILL.md). The default baseline DB is empty apart from migrations; no workspace, chats, audience, media, billing allowance or integration is seeded. Only landing/auth navigation runs without authentication. `scripts/authenticated.mjs` provisions its own disposable Clerk development identity, signs in through the real form, and prepares application state through the UI. It removes its owned Clerk identity/organization in `finally`. The optional `VERIFY_POPULATED_PRODUCERS=1` recipe supplies explicitly synthetic external account/Billing/ready-output prerequisites after UI workspace creation. See SKILL.md for dependencies, that fixture boundary, live Relay opt-in and recovery cleanup.

Use real Clerk sign-in and UI workspace creation for private journeys. Never inject workspace/auth state or use the mocked identity harness as a live proof. Capture action, screenshot, ARIA snapshot, errors and resulting persisted state. Keep evidence outside scratch state. If a listed entry point is not exercised, report it as not run. A missing precondition is a failed/blocked journey, not a pass. The single-feature generator proof does not certify the entire map.

- [Landing and auth navigation](landing-auth.md): all four public CTAs and protected Home redirect. Automated by `landing.mjs`.
- [Workspace identity](workspace-identity.md): creation, selection and owner rename.
- [Brand CORE](brand.md): profile fields, voice rules, promotion, service/products, archive, workspace isolation, and the opt-in distinct-member invitation/access/revocation proof.
- [Relay chat](relay-chat.md): submit, streaming/cancel, persisted reopening.
- [Studio and Library](studio-library.md): format discovery, saved drafts and search.
- [Campaign planning](campaign-planning.md): campaign entry points, audience/angle planning, immutable brief review and approval.
- [Publishing scheduling](publishing-scheduling.md): ready-media placement review, explicit approval, durable future job and Calendar.
- [Controlled Instagram scheduling](instagram-scheduling.md): owner connection and professional-account selection, genuine compatible copy, separate copy approval, placement confirmation and reloaded Calendar with controlled external Meta/storage boundaries.
- [Pilot connections](publishing-connections.md): empty five-slot inventory, missing-provider admission and workspace isolation.
- [Pilot usage](pilot-usage.md): persisted status, verified allowance/holds, remaining, refresh and workspace isolation.
- [Performance consent](performance-consent.md): pilot enable/withdrawal, reload persistence, workspace isolation and optional local erasure and re-enablement.
- [Settings and local Support](settings-support.md): saved language/notification intent, device theme/tour and local feedback draft workspace isolation.

Secondary areas not yet mapped: Radar/Intelligence, Analytics apart from consent, Datasets, Billing, Advertising, Provisioning, invitation resend/expiry/transfer flows, and worker/CLI operations. Add journeys when those areas are the verification scope; don't treat this initial map as exhaustive coverage.

Current boundaries: Planning review and approval use the production reference adapters, and Studio scheduling uses the production options/review/confirm routes. Empty local data lacks the prerequisites for a successful full flow. Use the explicit populated-producer recipe for isolated downstream integration proof: only the external account, Billing entitlement and ready Creative output are synthetic. The browser must create its campaign, brief, approvals, placement and Publishing job. A future job and reloaded Calendar prove scheduling, not worker execution or live social publication. Historical blocker reports do not certify the current implementation; read each new run's independent journey results.
