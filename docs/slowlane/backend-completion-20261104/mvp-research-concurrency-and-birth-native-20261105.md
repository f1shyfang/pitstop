# Conservation concurrency and delivery-birth native evidence

Conservation fixes GREEN; delivery-birth three original findings remain reproduced RED pending root fixes. All runs sequential, no browser/auth/provider effects or root source edits.

## Conservation RED

Actual `/tmp/mvp-research-conservation-draft-20261105.sql` hash45df32f565166567f67307f6924172be8c938dc6e32e1da316e0ad181a94279f installed with its real deferred triggers and actual family/hash helpers. Valid held two-child Meta baseline passed. Canonical pilot_research_v1 intent reservation INSERT without operation/lines committed (1/0/0). Two READ COMMITTED sessions inserted distinct not_submitted finalities. A fixture-only AFTER-constraint advisory barrier ordered after actual family checks paused both committers, and pg_blocking_pids confirmed both reached it. Both COMMITs succeeded after release, leaving2finalities/0aggregates/held1; fresh actual assert_family rejected23514. This is controlled interleaving, not Promise.all timing. Red log `/tmp/mvp-research-concurrency-native-20261105-attempt2.log`.

Attempt1 failed only due fixture combined parameterized CREATE+INSERT extended-query limitation; corrected by splitting statements, retained log and exact cleanup.

## Conservation repaired GREEN

Root added actual workspace→grant→research usage→operation FOR UPDATE prefix before family reads, and explicit v1-intent orphan rejection. Minimal fixture added real named identity_workspaces/grants/usage rows; no mocked lock calls. Repaired conservation hashb8481e0767536bd16609b8050cb79e5053eb0de939b430dfa0a3b89f461ed099. Green log `/tmp/mvp-research-concurrency-fixed-native-20261105-attempt1.log`.

Orphan INSERT rejected23514 and left0rows. First committer passed actual family check and blocked at fixture postcheck advisory barrier. Second blocked on real transactionid lock owned by first: pg_blocking_pids pid46125→46124, wait_event=transactionid; first46124→control46123, wait_event=advisory. Releasing barrier yielded one successful COMMIT and other23514 known-family missing aggregate. Final1finality/0aggregate/held1; fresh family assertion passes. No deadlock observed. Application lock ordering and broader race matrix remain unproven.

## Delivery birth RED

Actual birth draft hash9d1dcfd91fcb19a6e69a1a00d5bb8c7a394e90da05e4d972c1b1f4abb5f7fc42. `/tmp/mvp-research-delivery-birth-native-20261105-attempt1.log` confirms valid baseline COMMIT then three undesired accepted COMMITs: (1) insert delivery, SET CONSTRAINTS research_delivery_birth IMMEDIATE, then redact head and clear excerpt/payload/reference before COMMIT; final1delivery/redactedtrue/contentclearedtrue; (2) manual head origin with provider revision; (3) tab/newline-only excerpt. Source review `/tmp/mvp-research-delivery-birth-review-20261105.md` retained. Actual function/constraint-trigger SQL installed unchanged apart from namespace.

## Safety and limits

Each native run attested PostgreSQL170011, /tmp/fastlane-backend-native-20261104/data,127.0.0.1:55484,test_identitycanonical_20261105 OID126576,backend_test. Unique schema only; no publicDDL or public writes. All clients ended in finally, concurrent commit promises drained, advisory gate released even on error. Cleanup:
- /tmp/mvp-research-concurrency-native-20261105-attempt1.log: research_race_9429afc959bd4f5690171ebb262e1299, absence=True
- /tmp/mvp-research-concurrency-native-20261105-attempt2.log: research_race_56965502df7e4328b9ce0ea15faeb218, absence=True
- /tmp/mvp-research-delivery-birth-native-20261105-attempt1.log: research_birth_c5806fc4fdec4fe4b060c809cab415d0, absence=True
- /tmp/mvp-research-concurrency-fixed-native-20261105-attempt1.log: research_race_3e4be801773c477497579a4731e79965, absence=True

Seven actual protocol CREATE TABLE definitions plus minimal surrounding fixtures, actual helper/conservation/birth SQL; FK/immutability/birth/authority/audit/usage guards not globally composed. This proves the isolated reported predicates and concurrency outcomes, not full canonical migration/protocol/integration correctness. Entry hashes are in logs; scripts retained under /tmp. No active effects remain.
