# W04 shared capacity trigger routing audit

Independent read-only source/log review2026-12-11. No source/database writes or test execution. Actual immutable0036 and0026 definitions inspected in erasure checkout; their bytes match the current-main registered chain. C's first current-main native evidence w04-existing-account-native-first.log reports18PASS/20FAIL across38cases. One retained causal23514 identifies billing_pilot_validate_capacity_effect(), “pilot capacity effect audit does not identify its exact domain transition”, while inserting genuine publishing.connection.fail. This is a routing regression, not permission to manufacture another domain's audit.

## Exact overwritten surface

0026:494–498 routed generic capacity INSERT only when meter<>publishing.connections; Publishing meter routed to billing_pilot_validate_publishing_effect.0036:127–133 drops/recreates that same generic trigger, replacing the exclusion with only Planning marker exclusions (meter/producer/domain). Genuine Publishing now reaches BOTH generic Intelligence/Advertising owner validator and Publishing exact proof validator. Generic0035 has no Publishing operation audit mapping and explicitly permits only registered Intelligence after Advertising dispatch, so normal Publishing fails before correct validator can suffice. Planning special trigger remains correct and should remain unchanged.

0026:544–552 routed generic request INSERT/UPDATE by NEW non-Publishing domain, generic DELETE by OLD non-Publishing domain, and Publishing INSERT/UPDATE/DELETE to its own permanent binding validator.0036:151–157 drops only the named generic INSERT/UPDATE trigger and replaces it with generic INSERT excluding Planning alone. Publishing INSERT now also reaches generic request binding checks with no Publishing audit mapping. The original Publishing request guard/delete and generic non-Publishing delete trigger remain installed;0036 additionally adds an unconditional generic UPDATE/DELETE change guard. No other0026 trigger is dropped/replaced by0036. Generation/opening/result/deferred Publishing guards are not removed.

0036 adds Planning opening/effect/binding/deferred completion/campaign-transition checks but does not replace the owning validation functions. Generic function definitions current at0035 retain Advertising delegation and Intelligence exact owner/resource/receipt proof. Publishing0026 effect/result/generation/binding checks remain strict actual persisted producer/audit/vault/hash/predecessor validation. Planning0036 requires current member, same-transaction campaign/audit/allocation, original request receipt and completed settlement. Later migrations through0047 do not reroute these shared trigger names.

## Smallest forward-only repair

Append allocated0048 after0047; do not edit applied0026/0036 or existing validator bodies/audits. Recreate ONLY the two generic INSERT triggers with the union of prior exclusions:

```sql
-- Generic effect retains full Planning marker exclusion and Publishing meter exclusion.
WHEN (NEW.meter <> 'publishing.connections'
  AND NEW.meter <> 'planning.campaigns'
  AND NEW.producer <> 'planning'
  AND NEW.domain_operation NOT LIKE 'planning.%')
-- Generic request INSERT excludes each domain with its existing owning validator.
WHEN (NEW.domain_operation NOT LIKE 'publishing.connection.%'
  AND NEW.domain_operation NOT LIKE 'planning.%')
```

Keep Publishing/Planning-specific trigger predicates and every strict validator unchanged, including all declaration checks/FKs/deferred closure. Other Intelligence/Advertising effects continue through existing generic dispatch. Marker mismatches still encounter owning strict validators/table checks and cannot acquire authority merely by choosing a namespace. No grant/usage/data rewrite or provider call is needed.

Leave0036's unconditional UPDATE/DELETE change guard intact for the smallest repair. It is redundant for Publishing, but Publishing bindings are permanently immutable (0026:530); no legitimate Publishing UPDATE/DELETE path was traced. Simply adding an OLD.domain_operation non-Publishing exclusion would be unsafe: oldPublishing→newNonPublishing UPDATE could skip Publishing's existing NEW-domain predicate and the new generic INSERT-only predicate, leaving no mutation validator. If update/delete routing is intentionally redesigned, require explicit OLD/NEW union ownership dispatch and a separately justified need; it is not required to restore genuine inserts. Existing generic non-Publishing delete duplication is harmless strict refusal.

## Finite causal/acceptance tests

1. Preserve initial actual38-case RED and exact23514 cause. Prove the second generic binding INSERT regression under a valid real Publishing effect path; do not count a generic route500 alone as independent causal proof.
2. Under final35-chain migration, rerun real finite Publishing/OAuth producers: attach/select, refresh same slot, disconnect/release, restore generation, definite failure/no-account/cancel/revocation, uncertainty no resend, original known settlement after owner/session change. Require actual result/effect/audit/vault/usage assertions; no manufactured generic-compatible audits or fake terminal proofs.
3. Exercise genuine Planning current-member create/archive (and existing Performance-owned create receipt path where retained); maintain member policy, exact same-transaction receipt/audit/funding proof and original settlement. Exercise existing Intelligence/Advertising registered controls to ensure generic dispatch still validates them.
4. Adversarial inserts must still reject missing/wrong producer result, audit, tenant/resource/allocation/generation/predecessor/hash/request binding and cross-domain marker combinations. Check rollback leaves no partial effect/binding or usage change. These can extend existing actual producer fixtures; do not replace validators.
5. Preserve permanent binding UPDATE/DELETE refusal including oldPublishing→Planning/Intelligence/Advertising and the reverse direction, ordinary same-domain edits and Planning/Advertising deletes. These mutations must not silently escape through changed predicates.
6. Actual trigger-definition/native dispatch checks plus populated34→35 row/ledger preservation, fresh/repeat migration and all-prefix/baseline guard/native parity (representable scope only). Trigger routing semantics need native behavior tests, not0catalogdifference alone. Final actual-main integration and exact-head CI required.

The source supports a two-trigger forward routing repair. C/B may discover additional concrete failures after it; this audit does not pre-accept the whole W04 account workflow or widen deferred commercial/supplier/Identity scope.
