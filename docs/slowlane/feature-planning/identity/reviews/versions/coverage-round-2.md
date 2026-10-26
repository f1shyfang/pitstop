# Identity coverage and source ledger

Planning-only, 26 October 2026 (Australia/Sydney). Dedicated identity cloud conversation; independent subagents review documents, not implementation. New branch `MichaelF/identity-planning-20261026` starts at published `main`, not an implementation lane. No runtime files changed. Historical GO instructions are evidence only and grant no authority here.

## Immutable sources and limits

- Application baseline: `main` **61486fb99e470f2a72a39458cdc6be040989d7d4** (Clerk/Neon configuration). Default branch `MichaelF/copy-webapp-template` is older **eaae7b4b8094db91cfeb40950d5f0081ae82d206**; do not mistake it for current Slowlane application source.
- Recovery integration evidence: **a5c241ceba6356bc995dfdf9f15e3477ca0f8390**, `MichaelF/slowlane-recovery-integration`. Read `docs/slowlane/{domain-brief,shared-contracts,program,ui-ownership}.md`, recovery received identity, audit-identity-brand-creative, verified accounting, identity PRD/spec/contracts and actual identity modules/shared APIs in that tree. These documents do not exist on main; they are not silently treated as shipped.
- Identity handoff head **c302c961427fec38ff9d6ec7c6bf8ffb72294ab7**, runtime **11a169dfcbe52dd7d80a08dd9262712f933aaf4a**. Handoff documents root-relayed source approval and native 9-test / mocked-provider browser results, not new tests in this task. Publishing routing was a historical blocker, superseded below. All domains remain incomplete.
- Additive draft tree **dc38a64df3118c837ed0a25e9484532ae28e547c**, preserved recovery tag according to verified accounting: same-AppTx service authorization and returning audit UUID; source HOLD for await in non-async service test. Contracts mention these APIs ahead of branch code. Historical HOLD must not be relabeled, but it is superseded for current recovery source: actual `service.ts` and `audit.ts` now export both APIs, and the callback is async. `verification/draft-integration.md` records approved production **95d1a2bb3bcea23b0c9a6ba60efb79a58a013ab9** and test **684ed34e9814579c8f63f56a60e9f59212c2cb19** ancestry adoption. They are existing recovery code to reconcile, not missing APIs to rebuild.
- Latest recovery verification: source **385d07d4fdd50d714aa4347400fdffe77394f78a**, request-scope ancestor `a2b09a8` and Brand guard checkpoint **111a85dd9a738e006ed2cbfc8669b32548a49276**. Pinned report records typecheck/build and 534 tests passed/69 skipped; native suites stayed skipped. No tests rerun here. Latest signed-in browser report: setup passed, first workspace-create test failed because account menu overlapped button, three tests not run. Reviewed UI fix **1872ca540cdfa7aa2a1657e2b804f7b024afb166** has synthetic pointer-geometry proof only; fresh signed-in desktop/mobile rerun remains open. These later records supersede old Publishing-collision/blocking-draft statements without granting integrated acceptance.
- Inspected `apps/web/AGENTS.md`, PRODUCT.md, ClerkProvider layout, proxy.ts, users API/handler/schema, shell app.tsx and settings.tsx on main. No root AGENTS.md exists there. AGENTS requires installed Next.js guides before code; this task writes Markdown only.
- Actual UI evidence: current JSX for selector and Account/Workspaces/Members/Activity/Notifications/Language; visually inspected repository capture `apps/web/.impeccable/review/settings-desktop.png`. Capture has historical branding, so current JSX/PRODUCT takes precedence. No new running browser or live Clerk/provider test performed. Reference service was not accessed or modified.

Paths below are relative to `apps/web/`; M=main pin, R=recovery pin. Checkbox means inventoried and disposition assigned, not implemented or accepted.

| Covered | Feature/subfeature | Existing behavior and evidence | Target / dependency | PRD |
|---|---|---|---|---|
| [x] | Sign-in, session, signout, protected routes | M layout ClerkProvider, proxy clerkMiddleware; no route protection merely from middleware; shell/settings signout local modal | Real Clerk session; explicit API guards; safe clear | R1,R2,R5 |
| [x] | Account name/email/photo/password/security | M settings Account fixture name/email/session/password, local name/photo selection | Clerk UI, no custom credentials; unavailable capability states | R2 |
| [x] | App actor provisioning, legacy users endpoint | M users schema unique email, arbitrary-email POST; R actor/core and 0002 implement subject-based identity | Preserve unclaimed rows; never email-link; retire insecure POST | R1 |
| [x] | Workspace list/create/empty state | M two names and fixture plan cap; R core/workspaces + operations table | Stable UUID, owner creation atomic/idempotent; Billing creation policy deferred explicitly | R3 |
| [x] | Switch/bootstrap/fallback/multi-actor state | M useStored name; R provider/fence/api-fetch | Server preference CAS; deterministic fallback, late-response fencing, request scope | R4,R5 |
| [x] | Rename and duplicate labels | M local rename by array index; R versioned owner rename | Owner-only persisted label; stale-write conflict | R3,R6 |
| [x] | Roster, owner/member permissions | M fixture owner, local invitation drafts; R membership/workspace join | Read scoped roster; derive owner from pointer | R6 |
| [x] | Remove/leave/transfer | M local remove; R workspaces.ts has guarded operations | Consent confirmation; one owner at commit; current authorization | R6 |
| [x] | Invite/create/dedupe/consent | M add-or-invite copy, 14 days; R invitations.ts | No direct add; verified matching email + capability | R7 |
| [x] | Expire/revoke/resend/replay/rejoin | R invitations application + lifecycle tests | Exactly one terminal winner; no replay resurrection | R7 |
| [x] | Delivery, retry, unknown outcome, runner | M explicitly no email; R attempts, Clerk adapter, run-deliveries, CLI/internal route | Durable attempt/lease; fail closed, no sends in this task | R8 |
| [x] | Timezone/region | M local labeled defaults; R core/preferences | Actor preferences, versioned | R9 |
| [x] | Language/notifications | M local toggles; R prefs schema/application | Member language/personal prefs; owner workspace email defaults; no delivery claims | R9 |
| [x] | Activity/audit/filter/details/pagination | M fake business events/forever; R listAudit and shared audit registry | Real safe identity events; no false filters/retention promise | R10 |
| [x] | Tenant isolation/CSRF/cache/errors/validation | M no workspace backend; R auth/api/db/request scope and service modules | Shared locked mutation/scoped read contracts, bounded envelopes | R5,R11,R12 |
| [x] | Migration/schema integration/provider recovery | R 0002, shared schema, recovery native ledgers | Reuse reviewed code selectively; immutable numbered migrations; isolated DB only later | R12 |
| [x] | Disabled adjacent settings | M attribution/classic/delete/API/billing/social/autopublish controls | Handoff to owners; disable false success only in assigned regions | R13 |

## Ownership/dependency boundary

Ten domains: identity foundation; brand knowledge; intelligence research; planning strategy/Relay; creative assets/personas; publishing organic/social; advertising paid; performance attribution/metrics; billing credits/entitlements; provisioning supplied accounts. Separate Brand Kit and LinkedIn Outbound Generator planning conversations own their product behavior; identity supplies actor/workspace/role/audit/client contracts only. No outreach/message generation/send, branding data, social tokens, credit ledger, business notification dispatch, campaigns or metrics are owned here.

Billing owns workspace-limit policy; absence is not permission to invent a fixture cap. Publishing owns credential vault. Each domain owns durable jobs and narrow terminal reconciliation. Root migration/composition owner serializes shared metadata and UI seams. Current planning documents do not instruct any other chat or change its branch.
