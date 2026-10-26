# Specification review dispositions

Author /root. Round 1 reviewed specification SHA-256 `374f710a7082711b8cdde0bc0f9a67888e76116fcea49cc893758618bc5ba8cb`, preserved in commit `2fcab4b`. All four findings verified and accepted; none rejected or deferred as a document defect.

| Finding | Evidence verified | Version 2 disposition |
|---|---|---|
| INT-SPEC-01 | I handlers evidenceInput lacks kind; manual create is customer-oriented | S3 specifies kind/sourceClass combinations, strict immutable classification on correction, legacy default, manual trend window/limitations and explicit tests. |
| INT-SPEC-02 | I client.tsx ConnectedRadar reads status/newestRefresh/array observations and research.meta/billing/durableWorker | S3 keeps exact legacy DTO, adds opt-in view=v2 and rejects unknown view; coordinated caller migration/tests include unchanged client. Legacy multi-target refresh is explicitly unavailable until new single-target selector is mounted. |
| INT-SPEC-03 | I supports ten targets but Billing's proof and reservation bind a single request | S2/S3/S4 restrict one target/call/reservation per job. No hidden fan-out; distinct owner commands required. Pre-send transaction reauthorizes and commits the dispatch linearization point; sent attempts never redispatch. Quote must cover one bounded request. Tests cover multi-target rejection, separate jobs, unknown settlement, pre-send revoke/cancel and crash after intent. Producer amendment remains explicit activation blocker. |
| INT-SPEC-04 | I runtime.ts/worker-runtime.ts use META_AD_LIBRARY_ACCESS_TOKEN and TAVILY_API_KEY | S4 records exact names and shared validated config reader/fingerprint for capabilities and transport; wrong-name and shared-reader tests required. |

Fresh full independent re-review requested; these author dispositions do not constitute closure.
