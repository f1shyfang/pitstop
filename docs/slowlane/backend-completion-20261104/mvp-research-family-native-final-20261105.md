# Historical family and terminal hashes — native delta

PASS18/18 on attempt2 after root fixed source target binding. Original source/native finding preserved in `/tmp/mvp-research-family-review-20261105.md`; RED attempt1 retained. No worker edits to root-owned SQL/source.

Actual native positives: unresolved prepared child retains whole original hold; all-known zero-delivery result yields release; known persisted delivery yields capture. Actual SQL finality/aggregate/Billing hash chain and assert_plan/assert_family functions executed. Billing family singleton wrapper compared with canonical sorted JavaScript object hashing for both capture/release. SQL aggregate hash changes independently when policy_hash or intent_hash changes, closing previous field omission.

Negatives: premature final pointer, unknown committed quantity, unknown settlement evidence, wrong authorization request digest, finality hash mismatch, Billing wrapper mismatch, late delivery without matching original commitment; source wrongID+wrongversion, rightID+wrongversion and wrongID+rightversion (all terminal/aggregate/Billing hashes recomputed) reject23514. Privacy-clearing excerpt/payload after historical delivery retains valid capture family.

Exact relevant hashes:
- /tmp/mvp-research-canonical-json-draft-20261105.sql: `601e1a6dff35b58af4909ba58d9f26ec86dd3cd049e0eb85aea183f0a96649e8`
- /tmp/mvp-research-plan-hash-draft-20261105.sql: `5a42964790a553f97827d960a7e4cd48c9be4c8cb8dc87c4f5288360a41a74e8`
- /tmp/mvp-research-plan-guard-draft-20261105.sql: `68a1565be612c4bd804525ec0ce912db3df45690b3fc8ebb375b272d9904bed6`
- /tmp/mvp-research-terminal-hashes-draft-20261105.sql: `66fc3b62a1c7a28c508ffcd0b9883f21ef440c7116224605f7e7552c3c9b005d`
- /tmp/mvp-research-family-guard-draft-20261105.sql: `711f651bd616d925fff5c2886ca35f78abebdb9485fd0810082dffba68fc8883`

Script `/tmp/mvp-research-family-native-20261105.mjs` SHA256 `eeaff28ca9560aaa75b045b27f96c12179d95d2e0c4d8ca18bada3b882a49ddd`. Green log `/tmp/mvp-research-family-native-20261105-attempt2.log`, exit0. Red `/tmp/mvp-research-family-native-20261105-attempt1.log`,13PASS plus source-target unexpected acceptance; negative transaction forcibly rolled back before cleanup.

Every DB attempt attested PostgreSQL170011, data directory /tmp/fastlane-backend-native-20261104/data,127.0.0.1:55484,test_identitycanonical_20261105 OID126576,backend_test. Red namespace research_family_2abeb557253047c1b471d3a9b8cfeaa3 and green namespace research_family_17f21a6321dc4070a74166e4a0ffb366 dropped exactly; absence=true verified and connections ended. No publicDDL, browser/auth/provider effects or active runs remain.

Limits: actual seven protocol CREATE TABLE definitions with local PK/unique/CHECK constraints; minimal explicit supporting tables and actual hash/plan/family helpers. This harness deliberately omits FK/deferred/immutability triggers and uses controlled mutable rows to isolate historical assertion behavior. Positive delivery proves the historical function's predicates, not genuine provider delivery or birth usability. Privacy check is limited to fixture excerpt/payload, not full application erasure. No canonical migration/family completeness, usage/audit/birth/scheduling/producer acceptance claims. Future guards must stop appending/rebinding history; this suite only shows unaltered committed hashes detect late delivery. Finality reason classifier closure not validated: selected seams call for closed safe classifiers but the inspected pure plan contract supplies no concrete approved list; no list invented.
