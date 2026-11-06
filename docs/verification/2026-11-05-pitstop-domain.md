# Pitstop domain cutover — 5 November 2026

The existing Vercel project `prj_0WTrQdcPXWemKcLCQkbNLtZ6SsIc` was renamed from `slowlane` to `pitstop`. The new production domain is `https://pitstop.michaelfeng.me`; its Cloudflare DNS CNAME uses the project-specific target returned by Vercel, `64af910c4ef7b0c2.vercel-dns-017.com`. Vercel reports the DNS configuration valid.

The existing Clerk application `app_3L8gSkLszkdtLkiCpiiUEkyGPyy` was renamed to Pitstop and its production primary domain moved to `pitstop.michaelfeng.me`. Its five required DNS records were installed without Cloudflare proxying. Clerk reports DNS, email and both HTTPS hosts complete. Production `APP_ORIGIN` and the public Clerk key were updated in Vercel; secret keys were preserved.

The existing Cloudflare Worker was renamed in place to `pitstop-brand-jobs`, preserving its encrypted `INTERNAL_JOB_TOKEN` and every-minute schedule. Its deployed source now calls the Pitstop domain. Workers.dev and preview URLs remain disabled. Version `3ea6f6ca-081a-4c32-b326-6adfdcc1b9a6` produced a scheduled event with outcome `ok`, Brand HTTP 200 / failed 0, and media HTTP 200 / failed 0. All seven controlled Worker tests passed.

The web release uses a temporary source snapshot containing the baseline plus this chat’s branding/domain changes. Concurrent Dataset and Guido edits in the shared workspace are excluded. Two earlier release attempts failed because concurrent Dataset edits were initially captured; neither became production. The final snapshot explicitly restores both Dataset components and route to their baseline behavior, retaining the Pitstop back-link.

Storage bucket/database identifiers are retained; no data migration or credential rotation was performed.

Final production deployment: `dpl_93FgqDEX9cqRGjNtg43ujy5tqo8M`, READY, aliased to `https://pitstop.michaelfeng.me`. The remote Next.js production build and TypeScript checks passed.

A fresh anonymous Chromium context verified the Pitstop landing page, usable sign-in and sign-up email forms, and anonymous `/home` redirection to sign-in, with no browser page errors. The old domain returns HTTP 308 to Pitstop, retaining path and query parameters (`/brand?test=rename`). Production evidence is retained at `/tmp/pitstop-production-20261105/`. These checks do not include signing into an existing production account or submitting an email.
