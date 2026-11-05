# Source-class native regression evidence

PASS: 39/39 assertions after root backfill repair: 12 historical backfill cases and 27 actual INSERT/UPDATE trigger cases. No root SQL or repository files edited by this worker.

Red: `/tmp/mvp-research-source-class-native-red-20261105.log`, exit1, 6/12 failed against draft SHA256 `9d56576a47e2f3bab69d74e2b452535c0bcf21ccf15c40291a3d6923d1bb83d6`. Manual provider/version/both contamination and head-origin conflicts for manual/Tavily/Meta were wrongly classified. Root repaired the actual draft; no mirrored predicates or fixture-only SQL fix.

Green: `/tmp/mvp-research-source-class-native-green-20261105.log`, exit0. Actual repaired draft SHA256 `3f4cf582cfe7d2f2e940c545b4595bd1e31eba1d70b2b317b67177d484649665`. Script `/tmp/mvp-research-source-class-native-20261105.mjs` SHA256 `b75c061a9e4099c2ce6e70360f27e985813c803514aee5fdc8043cda65aeec37`.

Historical cases: valid manual customer/trend, Tavily, Meta, unknown provider remainsNULL, redacted known revision requires no content; contaminated manual provider/version/both and conflicting head origins all remainNULL after repair. Same 12 rows as red.

Trigger cases: rejects NULL class, unknown provider, head-origin spoof, incompatible class, contaminated manual provider/version. Accepts manual_review/manual_observation/trend observation/Tavily/Meta. Each supports same-class appended revision, rejects class removal by UPDATE (55000), and permits clearing content while retaining class. Otherwise valid manual_review→manual_observation appended revision is rejected. Actual trigger CREATE FUNCTION/CREATE TRIGGER text installed after backfill with namespace replacement only.

Both runs attested exact PostgreSQL170011, loopback127.0.0.1:55484, database test_identitycanonical_20261105 OID126576, rolebackend_test, data directory /tmp/fastlane-backend-native-20261104/data. All DDL only in owned unique schemas, statement timeout10s/lock timeout3s. Red schema research_class_b51af9fa83d24ed5933324de98a4541e and green schema research_class_f04fb0339caf49459411077dbdd8b9fd were dropped in finally, namespace absence=true verified, connections ended. No publicDDL/browser/provider effects; no active process remains.

Limits: two minimal explicit tables matching relevant real column names and source-class CHECK, actual PostgreSQL OLD/NEW behavior. No canonical migration/upgrade/FK/index proof. Content-erasure check covers fixture excerpt/payload fields, not the full production privacy path. Redacted legacy classification proves content-independent retained provenance, not restoration of deleted content.
