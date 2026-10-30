# Independent PRD review — round 1

Reviewer: /root/planning/prd_review (independent of /root/planning author). Date: 2026-10-26. Full PRD SHA-256: 55a5556d01e2097592725c064dfc24c1d55b986a1b50a6643be805c7c6d59165.

Inspected entire PRD and coverage; source PRODUCT.md, Analytics and privacy UI; evidence contract-freeze, source-authority amendment and source-configuration amendment (including normative closure refinements). No implementation/test execution or model-routing verification claimed. Verdict: REQUEST CHANGES.

## Findings

1. **PRD-R1-01 — learning winner semantics incomplete (P7).** Candidate minimum evidence is defined, but there is no definition of the optimization objective, ranking metric, ties or required comparable candidates. An implementation could select a winner by engagement count despite wildly different impressions and still satisfy the present acceptance language. Specify v1 objective/rate, minimum comparison set and tie/no-winner behavior. Explicitly keep conversion/revenue-based winners unavailable until comparable definitions/evidence are specified.
2. **PRD-R1-02 — retention lifecycle lacks clock anchors and raw-revision disposition.** The new binding defaults give 374d for aggregates/decision evidence, but omit start times and what happens to immutable metric/conversion revisions, signed import dedup records, and history markers. Retaining raw revisions indefinitely would undermine the stated privacy/retention release goal; expiring decision evidence at its input observation time could immediately invalidate a new decision. Define product retention clock anchors and whether remaining records are deleted, minimized or held only as unlinkable tombstones; technical specification can define the mechanics.
3. **PRD-R1-03 — new source configuration journey and evidence failure UX need acceptance detail.** P11 covers persisted properties/CAS, but the user journey never says how an owner selects an upstream-owned account, discovers failed authority validation or recovers after owner revocation/reconnection. Specify a source setup/revalidation flow, explicit no-secret browser rule, and what a member versus owner can do from unavailable analytics. This is essential to reconcile the existing backend's incomplete source setup, rather than merely adding another private contract.

No finding treats historical GO as current authority. Retention/consent/provider conflicts in retained historical text have an explicit precedence clause, but removing obsolete paragraphs would improve clarity and prevent implementation drift.
