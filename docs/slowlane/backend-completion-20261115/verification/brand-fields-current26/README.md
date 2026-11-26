# All Brand field controls and concurrent-tab rebase

`brand-fields-current26-02` passes three grouped cases: the original CORE and
fresh-session journeys plus the expanded field-control journey. All1,421 inputs
remain byte exact before/in the owned copy/after except cache scaffolding.
Launch, drive and cleanup exit0; owned Clerk deletion passes. Application source
is unchanged from e2c9678d. The run records HEAD125645fb plus the exact staged
Brand verifier additions in its source maps.

Each of15 actual field controls is opened, cancelled without any profile change,
saved through its real UI/HTTP200, reloaded and checked against a readonly profile
with exactly one revision increment. Each then submits an oversized value through
the UI, receives400, keeps its failed draft, and leaves the saved profile unchanged:
Name, What you do, Country, What you sell, Price point, Why they choose you,
Who buys, Niche, Reviews, Figures, Stock and dates, Logo, Colours, Other links,
and Assets. These are text fields; Logo/Assets text is not a media-upload proof.

A second real signed-in tab changes Country while the first holds a What you do
draft. Its stale save returns409 without replacing either saved field. The first
tab explicitly reloads, observes actual profile revision34 and the rendered
concurrent Country, then submits the preserved draft with expectedRevision34.
That retry returns200/final revision35 and both edits survive reload. Actual
request revision/status/body and readonly final profile are retained. No API
mutation, browser-state setter, version edit or idempotency override substitutes
for the UI controls.

Run01 had already passed all15 field subcases but retried immediately after
clicking Reload, without waiting for actual refreshed profile rendering, and
received409 again. Its exact request revision/body was not recorded; its instant
cause is not established. The successor changes only verifier synchronization:
wait for the actual GET200/new revision and rendered concurrent Country before
retry, while recording its real response before assertion. No application busy
guard, request/SQL timeout, business assertion or original failed artifact changes.
The subsequent clean run passes the same original field and concurrency checks.

Readonly Biome and Node syntax checks pass on the exact two source files used
by run02. `archive-map.json` records99 selected members and raw/archive hashes
with gzip round-trip checks: all selected text/JSON/ARIA for both runs, field
screenshots, source pins, cleanup, verifier-before bytes and wrapper. Repeated
CORE screenshots are omitted; those journeys' text/results/reads remain. The
final screenshot was inspected; DOM and persisted responses corroborate all
field values beyond its visible scroll region. Secret-pattern scans match no
long Clerk keys, session JWTs or signed URL signatures.

This expands text-field/cancel/error/stale/rebase coverage. It does not certify
Brand audio/media upload, downstream generation or website-refresh workers, and
is not whole Brand/112-obligation acceptance. CORE callbacks overlap earlier
runs and are not summed as independent coverage.
