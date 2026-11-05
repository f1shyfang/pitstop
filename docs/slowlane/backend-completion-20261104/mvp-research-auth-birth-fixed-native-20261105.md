# Authorization birth scheduling repaired

PASS6/6 using actual revised birth-transaction draft hash `3a64214e0df44b5e48d58a68dce0248e9e89dc783ac691e271d060426726402e`. Root added finality AFTER INSERT constraint trigger invoking existing same-transaction birth recheck helper. No worker SQL/source edits.

Original exact earlyflush path now rejects23514 after inserting child0 finality; all-immediate variant also rejects23514, leaving no authorization from either rolled-back attempt. Positive separate authorization transaction commits, later finality transaction commits; historical family and required audits remain valid with1authorization/1finality/0aggregate/held1 because child1 unknown. No provider call performed.

Green `/tmp/mvp-research-auth-birth-fixed-native-20261105-attempt1.log`, exit0. Original RED retained `/tmp/mvp-research-auth-birth-native-20261105-attempt1.log`. Script `/tmp/mvp-research-auth-birth-fixed-native-20261105.mjs` SHA256 `2d85e4627effd5d7f45ef4072fe63981093b0b76c757cefd73aa877c1ab07cf9`.

Exact native attestation PostgreSQL170011,/tmp/fastlane-backend-native-20261104/data,127.0.0.1:55484,test_identitycanonical_20261105 OID126576,backend_test. Unique research_auth_1fd12db7443145a2a1488226532c22a2 dropped, absence=true, connection ended. EFFECTS CLOSED; root notified. No publicDDL/browser/auth/provider effects remain.

Limits unchanged: actual7protocol CREATE TABLEs and pertinent SQL helpers/triggers on minimal dependencies, not full canonical FK/runtime admission/receipt/grant integration. Prepared fullcanonical18 migrator plus realBillinggrant/receipt/audit seed plan is `/tmp/mvp-research-auth-birth-harness-ready-20261105.md`; implementation/execution of that broader integration remains separately leased. No feature-readiness claim.
