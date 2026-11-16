# Billing enrollment database clock

Genuine Meta OAuth setup exposed a native pilot-enrollment failure before any
provider request. The initial opening projection assigned an application Date
to `billing_pilot_usage.updated_at`, whose initial value is PostgreSQL `now()`.
When the application timestamp preceded that database timestamp, the existing
immutable projection guard correctly rejected the backwards update with 40001.

The projection now uses the same PostgreSQL transaction timestamp as the
initial row. Grant and opening snapshot cutover timestamps retain their existing
meaning; applied migrations and database guards are unchanged.

A focused native regression runs the real Identity enrollment, Billing grant
and Creative opening collector with only the application's Date clock one
second behind PostgreSQL. PostgreSQL time, persisted facts and guards remain
real. The original implementation failed with the same 40001; the corrected
implementation committed all usage rows and preserved their database timestamps.

The regression plus the 32 Metrics owner/metadata cases passed: 33 tests across
five files, no skips, on the 22-entry native chain with the explicitly staged
Metrics metadata candidate. This does not establish registered migration 0030
or full backend acceptance. The regression test received a formatter-only change
after that combined run; subsequent exact-source verification remains recorded
separately. Raw logs are retained in the local evidence directory as
`pilot-enrollment-clock-red.log` and
`metrics-owner-proof-final-candidate30-33.log`.

Recovery qualification, 16 November: those two temporary raw logs were lost
during the runtime reset. The committed regression and qualified result above
survived. Exact-source native verification is being rerun against the newly
allocated persistent PostgreSQL17 cluster; its results are separate evidence.
