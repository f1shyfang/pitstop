# Local user-flow harness

This harness substitutes only the external `@clerk/nextjs` client and server
modules. Next.js 16, the application router, React components, proxy routing,
identity application services, API handlers, authorization checks, repositories,
and the local PostgreSQL database remain real. No request or repository layer
is mocked, and the harness does not manufacture API responses or provider
success.

It is for explicitly approved local E2E runs only. The Next config enables the
aliases only when all values match the fixed local profile:

- `NODE_ENV=development`
- `SLOWLANE_USER_FLOWS_E2E=synthetic-clerk-v1`
- `DATABASE_URL=postgres://slowlane_test@127.0.0.1:55432/slowlane_test_user_flows_20261029`
- `APP_ORIGIN=http://127.0.0.1:3210`

If `DATABASE_URL_UNPOOLED` is set, it must equal the same local URL. The guard
rejects non-empty live Clerk and provider credentials. The root test runner
owns database creation, migrations, seeding, environment setup, server start,
and browser execution. Do not point this harness at a remote or shared
database. Use a browser context with outbound network access blocked.

The accepted browser cookie is `sl_user_flows_subject`, with exactly one of
`owner`, `member`, or `outsider` as its value. Missing, duplicate, malformed,
or unknown values mean signed out. Each accepted value maps to a fixed local
Clerk-shaped subject and verified `.invalid` profile; the harness accepts no
caller-supplied identity, role, email, session, request header, or profile
fields. Browser automation should set the cookie directly for a pre-seeded
actor. The local sign-in and profile widgets are clearly labeled simulations;
they do not sign in to, create users in, or claim coverage of a live Clerk
tenant.

Next.js 16 uses Turbopack by default for development. The aliases are Webpack
resolver aliases, so the root-owned start command must use `next dev --webpack`
and bind only to `127.0.0.1:3210`. If the explicit guard is absent, the
application keeps its ordinary Clerk composition.

The planned browser matrix exercises real signed-in shell and identity
workspace flows (create, rename, select, preferences, sign-out), Brand profile
and product changes, Creative draft and persona changes, Planning state and
capability reads, Intelligence records with research unavailable, Advertising
offline draft CRUD, Publishing account/calendar reads, scoped Performance
reads, and Provisioning order/account reads with offer unavailable. Billing,
live-auth acceptance, and real provider-success paths are excluded. A flow
that requires a missing real dependency should report that state instead of
substituting a successful API or provider result.

Portable guard controls can be run with the web package's Vitest executable:

```sh
pnpm --filter @repo/web exec vitest --config test-harness/user-flows-e2e/vitest.config.ts run
```
