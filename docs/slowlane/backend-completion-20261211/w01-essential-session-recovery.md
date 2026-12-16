# Essential session recovery in the workspace shell

An explicit signout now checks the live Clerk subject and binding before clearing the workspace or contacting Clerk. A callback captured by a retired instance does nothing after unmount, a session change, or an actor replacement. The signout fence survives transient loading. A confirmed signed-out state retires old failures and late completions. An explicit retry is still available for the current failed session. The shell keeps prior tenant data hidden during recovery.

## Verification

Two initial failures exposed retained callbacks. The first 92-test run also had a separate TypeScript failure in a test double, which was corrected before the succeeding type check. Three more review failures covered loading, a confirmed signout, and late resolution of old operations. The five-file suite then passed 95 tests. The mounted shell waits for the first Pilot read before exercising signout or a focus refresh. That dependency was observed racing on the unchanged shell in the first CI run of #160. Counts after signout, stale data rejection and explicit retry remain asserted.

On `a680d3bd7228324a848794aeac438dbd4c326e6f` against `385127361c587aaa63978bf06d43b196ce519dbb`, Next route generation, full TypeScript, scoped Biome (59 existing warnings) and all 95 tests passed. Independent review passed 27 focused checks including five additional probes. React reported existing act warnings. Counts overlap between runs. [Source and log hashes](evidence/w01-essential-session-recovery) include failing and successful attempts.

Controlled Clerk and request doubles verify shell behavior only. Signed-in browser and external provider behavior are unverified here. The slice leaves workspace departure, invitations, role administration, profile administration, and commercial features untouched.
