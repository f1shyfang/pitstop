# Production release, 5 November 2026

User explicitly approved deployment of the database transfer fix.

- Live URL: https://slowlane.michaelfeng.me
- Merged PR: https://github.com/f1shyfang/fastlane-proj/pull/103
- Production commit: 53ebf58a89e815904c9a847a945dd370862f09cb
- Deployment: dpl_FDYFnmoQEx9fAk4UjKTnUXzMxmgC, READY, Next.js, production, syd1.
- Vercel alias inspection confirms all production aliases point to this deployment. Production build-to-ready was about 40 seconds.
- PR release checks all passed: quality (lint, types, full tests and build), native PostgreSQL and dataset worker image. See ci-final.json.
- Public landing 200, browser-mode Home/team sign-in redirects 307, unauthenticated chat GET/HEAD 401. See public-smoke.json. These are public/auth-guard checks, not authenticated product journey proof.
- Initial runtime error scan for this deployment returned zero error records. The window is short and includes unauthenticated probes, so this does not establish healthy authenticated traffic. No drains are configured (drains.json); monitoring configuration was not changed.
- Direct production database SELECT 1 still fails with PostgreSQL 53000 quota exceeded. See database-after-deploy.json. Workspace identity, teams, saved chat reopening and actual production transfer savings remain NOT VERIFIED until allowance returns.

The first CLI staged deployment was BLOCKED by Vercel Git-author collaboration validation. It was not promoted to the custom domain. The normal authenticated GitHub PR merge produced a successful Git deployment; no membership or protection settings were weakened. Main advanced with a disjoint Intelligence source-query fix during CI; the normal merge preserved it. rollback.json records the immediately prior deployment and the initial snapshot.

The first public probe omitted Accept text/html and got an unauthenticated 200 shell for app routes. The probe was corrected to use browser-mode headers; retain public-smoke-initial.json as the negative observation. No product code changed to satisfy that gate.

Evidence and release audit trail are local in this directory and ../decisions.tsv. Original unrelated workspace changes remain intact. No production schema, data or billing settings were changed by this release. The repository's committed verification report records the pre-release state; this document records the completed release.
