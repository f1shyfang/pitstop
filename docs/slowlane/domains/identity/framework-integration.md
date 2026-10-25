# Local Next.js and Clerk proxy integration

Root reproduced a pre-existing framework integration failure on Next.js 16.4.2: `/sign-in` at the exact `127.0.0.1:3200` origin returned 500 or timed out. NextURL normalized the loopback hostname to `localhost`; Clerk's request decoration then caused Next to proxy the rewritten URL back into the app.

The minimal fix is `skipProxyUrlNormalize: true` in `apps/web/next.config.ts`, supported by the installed App Router proxy guide. It preserves the incoming URL for Clerk. It does not bypass authentication or relax the configured Origin/Fetch-Metadata checks.

Evidence: root's isolated controlled experiment changed the same curl request to HTTP 200 (reported 1366 ms). This cloud lane independently read the installed guide and passed typecheck and targeted Biome after the source change. The root curl result is reported evidence, not a claim that this lane exercised a live Clerk session. Root is rerunning actual signed-in journeys against the integrated app.
