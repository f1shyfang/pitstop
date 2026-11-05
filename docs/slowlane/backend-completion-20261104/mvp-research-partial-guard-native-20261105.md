# Partial guard native evidence

Status: PASS 25/25 actual PostgreSQL transition/assertion cases on attempt4 after root repaired draft CASE syntax and fixture JSON casts were corrected. Root authorized bounded execution after owner06 cleanup. No repository source changed.

Script: `/tmp/mvp-research-partial-guard-native-20261105.mjs`, SHA256 `88faff3dbcedcddb7843916763a0541742b393046ac6174a2a3957da7f1b1ee5`. Syntax checked. Explicit RESEARCH_GUARD_NATIVE_GO=1 gate; hardcoded exact loopback URL, no environment DB fallback. Actual SQL drafts are installed with only public namespace qualification rewritten into the unique owned schema; no regex or JavaScript implementation of trigger behavior.

All four attempts attested PostgreSQL170011, data directory `/tmp/fastlane-backend-native-20261104/data`, address127.0.0.1, port55484, database `test_identitycanonical_20261105`, OID126576, rolebackend_test; preinstalled pgcrypto required, never installed. All DDL in unique research_guard_UUID schemas. Statement timeout10s/locktimeout3s; cleanup nested finally always closes connection.

Preserved failures:
- `/tmp/mvp-research-partial-guard-native-20261105-attempt1.log`: SQL42601 position1985; schema `research_guard_b553f96dded146cf9f5d30f4d1513b7f` exact DROP + namespace absence true.
- `/tmp/mvp-research-partial-guard-native-20261105-attempt2.log`: added installation-stage diagnostics. Canonical JSON, plan hash and immutability drafts installed successfully. Plan-guard CREATE FUNCTION failed SQL42601 position1985 at line25, bare CASE WHEN ... THEN comparison inside PL/pgSQL IF. Schema `research_guard_286c2c94c17e47a1ab5ce3fea4b25c85` exact DROP + namespace absence true. Reported root; no root-owned SQL edits.

Passed test matrix: accepted plan; input no-op/change/replacement/non-array/clear/restore and post-clear plan validity; initial acquisition same epoch denial, fresh acquisition, same-epoch replacement denial, lease renewal, same-token epoch advancement denial, release, epoch recycling denial, epoch without token denial, reacquisition, decrement denial, sealed authority renewal denial; internally consistent invalid generation0/-1, config nonhex/uppercase/short rejection; maximum positive int32 generation acceptance. Negative cases run inside transactions and forcibly rollback unexpected acceptance. JSON parameters serialized and explicitly cast text then jsonb, avoiding postgres-js JSON autoencoding of serialized text.

These are minimal explicit fixtures executing real draft SQL helpers/triggers with real OLD/NEW records. They do not prove canonical migration/family/FK behavior, full deferred conservation, audit/usage gates, runtime privacy flow, or providers. Draft hashes are recorded per attempt in logs. No active run remains.

Final evidence:
- Attempt3 preserved at `/tmp/mvp-research-partial-guard-native-20261105-attempt3.log`: repaired draft compiled, but fixture serialized JSON was autoencoded because parameters used ::jsonb directly. Baseline intent validation rejected23514. Root identified the correct ::text::jsonb strategy; changed only owned fixture script. Schema `research_guard_699e4e3d9e8449fe8b85db132cfa2556` dropped with absence true.
- Attempt4 `/tmp/mvp-research-partial-guard-native-20261105-attempt4.log`: exit0, 25/25 PASS. Root-owned repaired plan-guard hash `68a1565be612c4bd804525ec0ce912db3df45690b3fc8ebb375b272d9904bed6`; immutability hash `0315419d49fbd1cb78cfad3c10b8fbcc8372b21bb56b69e6f80d0973d4896141`.
- Final owned schema `research_guard_7f0910a5efa041d2a4c8b378791acf06` dropped and absence=true verified before connection end. No active native run remains. No public DDL, source edits, browser or provider effects.
