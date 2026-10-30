# Brand feature coverage and ownership checklist

All rows inventoried from evidence.md. Checked means covered by this planning set, not implemented or accepted. PRD criteria K1–K15 are stable trace IDs. U/R identify pinned source states in evidence.md.

| Coverage | Feature/subfeatures | Existing behavior/evidence | Remaining work and dependency | Criteria |
| --- | --- | --- | --- | --- |
| [x] | Identity: Name, What you do, Country | U field modals/localStorage; R allowlisted persisted fields (E2/E6) | Adopt/reverify candidate, empty workspace truthfulness | K1,K11 |
| [x] | Offer: What you sell, Price point, Why they choose you | U fixtures; R provenance-bearing values | Preserve descriptive prices, no charging | K1,K13 |
| [x] | Avatars: Who buys, Niche | U editable text; not personas/research | Approved knowledge only; Intelligence owns discovery | K1,K13 |
| [x] | Proof: Reviews, Figures, Stock and dates | U misleading fixture assurances possible; R provenance | User/source attribution, no verification claim or invented proof | K1,K13 |
| [x] | Look: Logo, Colours, Other links, Assets | U free text, fake logo-on-file sentence | Preserve textual knowledge; ready bytes distinct; Brand Kit owns structured visual onboarding | K1,K10,K15 |
| [x] | Do/Don't tone rules; add/remove/order/cap/duplicate | U 10 each client cap; R persisted normalized rules | Native concurrent cap/idempotency acceptance | K2,K11 |
| [x] | Promotion exact text, inclusive last day, clear/expiry/timezone | U local text/date; R context computes expiry, current runtime UTC fallback | Expose actual timezone/fallback; no invented Identity timezone API | K3,K13 |
| [x] | Pronunciation saved brand name, text edit, confirm, reference audio attach/replace/detach | U hardcoded phonetics/notifications/file selection; R versioned confirmation and upload helper | Actual private audio/probe, revocation/name-change invalidation and UI acceptance | K4,K8 |
| [x] | Website edit/refresh/progress/suggestions/apply/dismiss/recovery | U unavailable notification; R durable jobs + hardened public metadata fetch | Name/What you do only in v1; authenticated scheduler, safe network acceptance; rich extraction delegated to Brand Kit | K5,K12,K15 |
| [x] | Products/service mode and service description restore | U service only written on blur; R persisted | Preserve inactive mode without using it in new context | K6,K13 |
| [x] | Product add/remove, name/description/display price, cap 24, archive | U client add/remove; R server candidate | No new product editor; verify cap races and historical snapshot semantics | K7,K11 |
| [x] | Product photo upload, attach, ordering/main/fallback | U photo selection disconnected; R ready adapter/helper/UI candidate | Actual Creative upload/probe/quota, native association lock proof | K7,K8 |
| [x] | Competitor brand references: list/add/edit/remove/name/site/description | U local list, required name despite “name or site” copy; R Intelligence-owned module | Intelligence persists member-read/owner-write reference CRUD; this item supplies navigation/read seam, no duplicate tables or research | K9,K13 |
| [x] | Demo video upload/private preview/detach/empty/limits | U 100MB/30s copy but 10MiB local skip; R server association | Creative-owned UI integration and measured MP4/MOV ≤100MiB/30s | K8,K10 |
| [x] | Photos/videos: logo/product photo/general photo/footage/past ad; manual correction | U data URLs/manual removal with auto-sort claim; R association/classify/order API | Creative-owned general association UI missing; past_ad video-only until cross-owner ratification | K8,K10,K15 |
| [x] | Loading/empty/save/error/conflict/permission/unavailable; switch/signout fencing | U local notifications; R Identity and Brand client candidate | Signed-in end-to-end acceptance and durable replay handling | K11,K12,K14 |
| [x] | Context consumers, revision/provenance/effective values/media availability | R schemaVersion1 context; no competitor data in Brand aggregate | Planning/Creative consume; Intelligence separately resolves references; Brand Kit writes through canonical commands; Outbound optional manual fallback | K13,K15 |
| [x] | Migration/recovery/observability/tests/rollout | R 0003, review/handoff ledgers | Do not regenerate 0003 or adopt unreviewed upstream drafts; forward delta only after integrated drift audit | K11–K15 |

## Boundary/dependency register

- Identity: verified actor, member/owner policy, workspace lock/AppTx, audit, private errors, frontend request generation. Both member and owner may manage Brand; no read-only role exists in current contract. Service jobs reauthorize initiator.
- Creative: bytes/storage/scan/probe/quota/private previews/lifecycle, usage policy, general MediaUpload function. Brand owns references and product/audio consumer seams, not a duplicate library.
- Intelligence: competitor reference records and CRUD plus research; preserve Competitors function ownership. A Brand reference is not a competitor-ad research result.
- Brand Kit #17: PDF parsing, rich website learning of products/audiences/voice/palette, onboarding/review. Brand supplies destination knowledge/revision/provenance/media contracts; no new parallel Brand Kit PRD/spec/plan here. Proposed handoff must be ratified by that item; no contact sent.
- Planning, Creative: approved immutable context snapshots; no generation implementation here. LinkedIn Outbound #23 remains independent with optional Brand integration; do not build its screens/providers.
- Billing: upload quota in Creative; no paid extractor/classifier enabled by this plan. Core manual Brand editing requires membership, not generation credits. Plan-ended restrictions on Relay/generation remain intact.
- Publishing/Advertising/Performance/Provisioning: no new commands or behavior; can consume approved context via their owners. Ten domain boundaries remain as E3.
