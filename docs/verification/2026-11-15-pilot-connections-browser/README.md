# Pilot connections and HTTP authentication, 15 November 2026

The fresh corrected isolated run passed six bounded journeys: real Clerk TEST
sign-in/bootstrap, workspace create/rename, both workspace-switch entries,
cookie-free service HTTP authentication, pilot connections, and Analytics
consent. It created two genuine pilot grants through the UI and no commercial
Billing account, link or subscription. No paid-producer or live-provider opt-in
was used. Clerk is the only external authentication boundary exercised.

Connections shows zero connected/held units out of five, persists through reload,
and has the same state through Integrations and Account setup. YouTube Connect
returns503 with no configured social credentials; it creates no OAuth flow,
account or vault row and leaves both workspaces' capacity unchanged. The second
workspace remains isolated. Read-only SQL corroborates these facts. Analytics
consent completes enable/disable/reload and workspace switching; the primary
physical row ends disabled at generation2 and the second remains the virtual
initial generation0. This does not prove OAuth/provider acceptance or publication.

The first run passed five journeys and failed the HTTP probe. Actual scoped
Performance imports returned500 because constructing Request from Next's wrapped
Request violated an internal private-field brand. Three wrapped-request tests
reproduced the exact error. The fix authenticates the original request, obtains
workspace scope from server route params, verifies bounded bytes/HMAC, then
constructs the buffered handler request from its URL with the server-owned
workspace header. It preserves the existing transaction, owner and entitlement
checks. Routing and request tests passed77 cases; independent request review and
three regressions passed. The fresh corrected run's five service POST paths return
handler401 `Service authentication required.`; interactive consent retains
Clerk401 `Sign in to continue.` No service job was authorized or executed.

Both runs applied the actual20 registered migrations in separate disposable
clusters, with205 tables. Evidence identifies base HEAD3cb5a17a plus local source
overlays, rather than attributing the run to a later integrated commit. Actual
copied source hashes are retained. The corrected copy has one explicitly recorded
comment/formatter difference in the expiry runtime; no expiry work runs in this
browser proof. Untracked, unmounted Advertising and consent-worker work was
excluded. A behavior-preserving attribution-helper extraction was included,
without any claim of consent-job execution. The launcher also changes webpack
cache configuration and generated Next declarations in its scratch checkout.

Exact-owned Clerk users/organizations and both local instances were cleaned.
Failed results remain beside corrected proof. Other feature journeys excluded
by the focus are recorded as not run. Full integrated build/test acceptance,
consent-worker behavior, and live social effects remain separate work.
