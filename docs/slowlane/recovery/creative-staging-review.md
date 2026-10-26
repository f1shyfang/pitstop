# Creative recovered staging review — 2026-10-26

Verdict: **NEEDS WORK / no code admission**. This is a focused independent read-only review for the next repair plan, not broad Creative approval or completion. Zero tests, typechecks, provider calls, migrations, fetches, ref changes or source edits were performed. Only this report was written. Existing chats, source owners and unrelated working files were preserved.

## Exact evidence

- Binding: `4c0b22e5b365d23e86daed5266c71c680d9f8f48`, including parent `41517e94578b220294e58913992f66225341ef91`.
- Distribution: `0bba9fb9972d93a5ade01c2c9325bde00237b7e4`, including predecessors `5239cbcc`, `303b488c`, `f6064bdf`.
- Verified common ancestor: `0f99136757e6c84a1fea2b757fc1f729c1033e01`. Diff from that ancestor is six binding source files and four distribution source/test files, with no overlapping paths.
- Billing supplied-AppTx producer: `ef5ab1aec07666e25d1eba94a701e31521093eed`, including runtime-composition.md, consumer-runtime.ts, media-quota.ts and actual Identity boundary.
- Advertising dependencies inspected by immutable SHA: `8ebb082bd36b2afc8c05270ae981445c58bdb7a9` and `4c91818fa4bb030c57a3ec597519f3af18354cdb`. Neither is blanket Advertising approval.
- Reviewed received/creative.md, audit-identity-brand-creative.md, program.md, approved Creative PRD/specification/plan and their review dispositions, plus actual media producer/repository/recovery, generation runner, storage and distribution code. Applied the code-review skill in focused read-only mode; root's explicit report destination supersedes its default report path.

All line references below are to the named exact Git object, not the moving checkout. `git show SHA:path | nl -ba` reproduces them.

## Confirmed findings

### 1. P1 — actual committed cleanup cannot reach the new default terminal reconciler

At binding `4c0b22e`, infrastructure/runtime.ts:112 leaves outputQuota null; media/media-runtime.ts:68–74 therefore constructs terminal-only recovery. Its selector in media/postgres-media-recovery-repository.ts:23–28 accepts only rejected / cleanup_pending / committed rows. But media/postgres-media-repository.ts:184–191 still changes quota_state to release_pending whenever a reservation ID exists. It does not preserve committed state or project the authoritative Billing state.

This is reachable: application/media-recovery.ts:143–147 sends a revoked creator's quota_commit_pending row to cleanup. With an actual quota adapter, Billing may already have committed while Creative still has commit_pending after a lost response/failed markReady. cleanup:60–64 obtains committed Billing state and calls markCleanupPending; that writes release_pending. New app-media-recovery-sql.ts:187–196 requires quota_state=committed to finish atomically, so it rolls back terminal settlement. Subsequent terminal-only scans exclude the row. Without a quota adapter, the earlier quota_commit_pending row is excluded before this transition altogether. The follow-up changes eligibility before claim, but does not repair either producer state.

Fix direction: model cleanup intent separately from authoritative quota settlement state; recognize actual pending/unknown producer states through genuine same-AppTx reservation evidence. Preserve verified committed bytes for terminal deletion reconciliation. Do not simply relabel all release_pending rows as committed or bypass evidence. Publish current-member media commit/release and narrow revoked terminal reconciliation as distinct paths.

### 2. P2 — terminal-only cleanup still starves behind ineligible rows

At `4c0b22e`, media/postgres-media-recovery-repository.ts:23 gets the generic limited candidate list before filtering at :24–28. The actual SQL in media/postgres-media-repository.ts:278–284 orders all recoverable rows by updated_at and applies LIMIT first. Twenty old nonterminal rows can therefore occupy a runner's entire twenty-row candidate set forever while a valid later terminal row is never examined. The excluded rows are now correctly not leased/updated, which makes repeated oldest-first starvation stable.

Fix direction: put eligibility into the database selection before LIMIT, or implement bounded stable paging through candidates. Test with at least limit ineligible rows ahead of one eligible row; assert no ineligible claim and eventual eligible progress.

### 3. P1 — the runner does not share its 30-second execution budget

At `4c0b22e`, presentation/runner-handler.ts:46 awaits generation, then :47–51 starts recovery with a fresh Date.now()+20,000 deadline. application/generation-jobs.ts:317–329 already creates a separate 30,000ms deadline after its due-work query. application/media-recovery.ts:193 claims the batch before checking the deadline at :199, and only checks between rows; storage/probe calls receive no shared remaining budget. A generation run consuming its allowance may therefore start new storage cleanup afterward and overrun the authenticated runner window. A single recovery row can itself span repeated S3 calls beyond its nominal deadline.

Fix direction: create one absolute deadline at handler entry and pass it through generation, selection/claim, recovery and external IO. Stop starting effects when time is exhausted; abort cancellable provider/storage/decode work using the remaining budget. Preserve unknown outcomes and durable receipts on timeout, and never interpret abort as definite provider failure.

### 4. P1 — normal production media/generation composition remains unavailable

This is a verified inherited gap, not a new regression attributed to the two staging commits. At `4c0b22e`, infrastructure/runtime.ts:112–121 has null output quota and unavailable materialization; :136 and :146 hard-disable generation; :151–156 retains the placeholder Billing port. Wiring a terminal deletion callback at :113–118 does not bind actual generation quote/reserve/lookup/capture/release or media reserve/commit/release. application/media-service.ts:276–278 still persists intent, reserves quota and stores reservation ID as separate operations. Its MediaQuotaPort and GenerationBillingPort (generation-jobs.ts:75–80) do not accept the owning genuine AppTx, unlike actual Billing ef5ab1a's published API.

Fix direction: bind Billing's actual supplied-AppTx generation/media facade through genuine user/service contexts, and atomically persist the returned immutable billing operation/reservation ID with Creative intent. Keep external IO outside transaction locks. A lost reserve response must not leave an unlookuppable reservation or cause another spend. Missing live credentials do not justify leaving these internal bindings absent.

## Distribution follow-up disposition

At `0bba9fb`, distribution-media.ts:586–604 now calls resolveEvidence on the same genuine AppTx before private range IO, compares source revision, policy revision and mandatory disclosures, and fails closed on mismatch. This closes the specific missing-current-evidence-call finding against f6064bdf. The persisted resolver at :651–725 locks/rechecks actual variant/media/job/quote/annotation facts, the exact quote consumption, settled verified output and matching input hashes. It does not invent empty labels. Strict configuration parsing rejects missing/unrecognized policy, while an explicitly configured empty rule is permitted.

This is **source progress, not acceptance**. The production factory parses policy once at creation (:171–177); authoritative policy is the explicitly configured deployment snapshot, not a database policy reread. The added test supplies a changed resolver to a new reader (:502–519); it does not prove production factory behavior when configuration changes while a reader is retained. If root requires in-process policy revocation without rebuilding composition, add a current policy resolver/version source and test one retained reader across revision/removal. If policy changes require deploying/rebuilding the factory, document that lifecycle and test it. This review does not invent a hot-reload product requirement.

The private Publishing range path still verifies genuine publishing.jobs.run capability, current member authority, exact retained immutable object/version, active live job/fence/effect, approved current placement/review snapshot, disclosure subset and output state before S3 IO. Storage IO occurs after the transaction, as intended. No fabricated Actor or unsafe CreativeTransaction-to-AppTx conversion was added by these chains; the new reconciliation callback receives the actual tx. The existing media evidence adapter has a BillingTransaction-to-intersection type assertion; future composition must guarantee the real supplied AppTx instead of treating the type assertion as authority.

Advertising factory (:181–191) delegates to the actual MetaReadyImageReader; it does **not** use Publishing retention/policy SQL. At dependency `4c91818f`, meta-media.ts:28–54 checks current owner, exact ready version, advertising usage, MIME, measured bytes and checksum through Creative, then reads immutable bytes and hashes them (:57–68). Advertising's own launch review/policy/effect authorization remains its consumer owner's obligation. The Creative wrapper is not evidence that generated-image provenance/disclosure/current Advertising policy has been validated; root must trace those actual Advertising callers before accepting combined behavior.

Dependency detail: meta-media.ts SHA-256 is `8275607875454d78b8592cee84713148a02a635c95bdecd42a5ad3268c771618` at `4c91818f`, versus `a66afa0e4a738e44b6458dec054a0d3bd065bc9069f33b1b6aaeb4213a56a055` at `8ebb082b`. The new dependency forwards signal to storage.readImmutable. Creative staging's media-service.ts:65 lacks that input property; root candidate afcb5f9 also lacks it. Preserve/apply the separately held coordinated storage signal correction, and typecheck the exact combined dependency pins. The staging base itself lacks Advertising meta-media and shared service source, so standalone tree compilation is not a valid integration claim.

## Lock ordering and terminal authority

Billing ef5ab1a media-quota.ts:558 invokes the Creative verifier before occupancy lock at :582 and reservation lock at :584 onward. Creative media-quota-evidence.ts:49–70 already locks media/effect/reservation; ordinary Billing commit locks current scope, occupancy then reservation (:411–413). Existing genuine consumer Identity paths lock the workspace first, as does Creative recovery, which can serialize same-workspace paths. Therefore I do **not** claim a demonstrated deadlock solely from the apparent reversed reservation/occupancy order. The repair must define and test one real combined lock order, including the revoked terminal path and direct Billing use, rather than asserting a race from types alone.

The new atomic terminal update is useful: Billing reconciliation and Creative deleted state are in one actual AppTx, with persisted immutable deletion effect and live fence checked. Preserve that shape. Do not broaden this into revoked quote/reserve/new dispatch, post-revocation materialization or general service authority. Exact verified terminal evidence may settle only the already-persisted operation.

## Minimal next Luna repair/integration plan

1. Existing binding owner repairs actual state projection and pre-LIMIT selection; adds producer-state regressions. Keep the real same-AppTx terminal update. Integrate current-member media reserve/intent/returned-ID atomically with Billing ef5ab1a before turning on ordinary media. Establish lock order with native two-session verification.
2. Same owner replaces txless generation Billing placeholders with actual supplied-AppTx quote/reserve/operation lookup and persisted Creative terminal verifier. Persist the returned operation ID atomically; reserve before dispatch, capture only verified durable delivery, release definite failure, reconcile unknown without blind resubmission. Add input/source approval revalidation and revocation cases using genuine authority.
3. Same owner threads one shared runner deadline/abort budget, including both production storage interfaces and Advertising signal compatibility. Do not drop root's bounded IO correction.
4. Existing distribution owner finalizes configured-current-policy lifecycle tests and real SQL-backed Publishing range/provenance/retention tests. Root's existing Publishing/Advertising owners bind exact producer exports and prove their actual approved-policy/effect caller paths. No second storage implementation or duplicate consumer writer.
5. Fresh independent review of exact repaired source/test/dependency pins, then root sequential verification. No migrations allocated by this review; no policy invented.

Brand past_ad images remain a product-policy decision. Existing technical default: retain the currently enforced video-only past_ad association rule and its existing generic 50 MiB/10-minute video limits; do not silently permit images. If product ratifies images, reuse the existing image MIME/10 MiB/decode limits and coordinate matching association/UI semantics through the existing owners. Brand's demo_video 100 MiB/30-second and pronunciation_audio 10 MiB/60-second exceptions remain unchanged.

## Required verification matrix — all unrun here

| Area | Required evidence |
| --- | --- |
| Real producer cleanup states | held, reserve-response lost, commit_pending with Billing committed, release_pending, revoked initiator and missing member; no silent quota leak, no ready attachment/new spend after revocation |
| Selection | >=limit ineligible oldest rows plus eligible later row; predicate before LIMIT; no ineligible leases; stale fence cannot act |
| Atomic quota | failure between reserve and Creative ID persistence rolls both back; replay same binding once; changed binding denied; deletion receipt replay reduces used bytes exactly once with terminal Creative update/audit |
| Concurrency | native separate sessions with barriers around actual workspace/occupancy/reservation/media/effect locks; expiry/reclaim and revocation; no deadlock, duplicate settlement or stale effects |
| Deadline | generation consumes most/all shared 30s; no new recovery effects after expiry; storage pagination/slow bodies/probe aborted; ambiguous completion stays durable/reconcilable |
| Generation | quote input/version/approval stale, operation-ID lookup after lost response, reserve rollback, dispatch uncertainty, exact terminal proof, capture/release exclusivity, no redispatch/new spend after revocation |
| Publishing | production factory missing/invalid policy/storage; persisted provenance mismatch; real retention SQL; policy revision/rule removal; wrong member/workspace/fence/expired lease; released retention; stale version; hash/range/boundary mismatch; zero storage reads on denial |
| Advertising | exact factory + pinned actual consumer reader; signal reaches real S3 body; current usage/version/hash; stale owner/launch policy/review/effect and canceled signal deny before new upload |
| Root regression | focused policy/distribution tests; focused media recovery tests sequentially; three native Creative files with explicit isolated TEST_DATABASE variables; supplied-AppTx Billing cases; exact combined typecheck |

Authored distribution tests use SQL matcher fakes and a mocked withServiceWorkspaceMutation; they cannot establish PostgreSQL constraints, locks or real member revocation. Binding chain adds no regression tests. No current pass count or coverage is claimed. Root's earlier native four-pass corrective fixture evidence does not cover these chains.

## Safe combination with root corrections

The two staging deltas can be combined at the path level: six binding and four distribution paths are disjoint. They do not touch root correction `57e1cb173ddbfa7691227460c545890e319cb241`'s Creative schema/native fixture paths, nor a88fbf1's non-Creative fixture correction. Root should apply only reviewed deltas onto its existing corrective integration candidate, not replace its tree/ref with either staging tree. Preserve the native quote-expiry/seeded-variant/constraint fixture corrections, all later recovery documentation, and separately reviewed shared storage signal patch. This source-level compatibility is not an integration/test approval.

No Creative domain completion, broad source approval, live acceptance, deployment or paid effect is authorized by this report.
