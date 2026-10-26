# Independent limited framework review

**Decision: ACCEPT this limited change.** Immutable local `a245f60`, reported same tree remote `bc186d0f35cb4c1a64b18d2d1f8c34507026a877`, compared with `bdec6c0`. Full Identity findings F1–F8 remain CHANGES REQUIRED; this approval does not close them.

Inspected exact git objects for apps/web/next.config.ts, docs/slowlane/domains/identity/framework-integration.md, and native test cleanup diff. Read installed Next App Router proxy guide around lines259–312 and skipProxyUrlNormalize configuration page. Installed documentation explicitly supports original URL handling through this flag. No source edits or runtime/provider/DB actions performed.

Setting skipProxyUrlNormalize:true is a supported, narrowly scoped fix for preserving the URL passed to Clerk proxy, consistent with root's reported127.0.0.1->localhost rewrite-loop experiment. The diff does not alter Clerk middleware, Actor/workspace authorization, mutation Origin/Fetch Metadata guards or provider credentials. No auth bypass or Origin relaxation found. Documentation properly attributes curl500->200/1366ms to root instead of claiming independent live Clerk verification.

Native regression follow-up was moved inside the try block while synthetic service token/scope remain installed; finally still releases/awaits held lock and restores environment. This addresses the prior use-after-cleanup test failure without weakening production capability checks.

Minor nonblocking wording: config comment says Clerk rewrites127.0.0.1; framework document correctly attributes normalization to NextURL followed by Clerk decoration/rewrite. Align the comment when convenient to avoid overstating cause.

Evidence limits: root curl result is reported evidence, not independently rerun here; it proves page transport/render recovery, not authenticated Clerk flow. Retain exact-origin guard rejection and controlled signin/invitation journeys in integrated verification. No other source blocker found in this limited diff.
