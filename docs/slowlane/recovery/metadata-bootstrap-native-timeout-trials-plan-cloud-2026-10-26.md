# Stage B native timeout and transport-fault trials — draft

Status: **DRAFT, NOT GO**, 2026-10-26. Separate independent Sol medium review and root ratification/source GO are required. This document authorizes no execution, source implementation, grant, target creation/reuse, provider call or metadata/installer admission. Root's current global/native work remains exclusive.

## Required evidence and current state

The root-ratified Stage B plan is `metadata-bootstrap-fixture-plan-cloud-2026-10-26.md`, SHA256 `805b87cd5feee28cc88c28460862bde9112ff38e1a0626f4a464592e36413ab2`. Its section “Tests and separate timeout trials” explicitly requires:

1. “A controlled statement timeout after bootstrap must latch HOLD, with actual cancellation/rollback acknowledgement and independent post-rollback inspection.”
2. “Uncooperative query/cancellation and lost rollback-acknowledgement controls must latch HOLD and discard.” It explicitly permits injected driver failures if distinguished from actual PostgreSQL timeout/network-loss evidence.

Actual inspected fixture source is `53999b6e7b0c30b9d0372d39d00770cec24788cb` in `/workspace/slowlane-metadata-bootstrap-fixture-cloud-20261026`, inherited from2cd. It fixes terminal receipt hashing after68; exported DDL, collectors and driver remain unchanged. Root reports36 pure controls/type checks and now reports root5 native **2 PASS in1.64seconds and independent RECEIPT PASS** at539. These are root-relayed results, not execution by this planner. Root4 observed positive behavior remains receipt HOLD due to the earlier hash defect; its historical artifact is not upgraded by root5.

The current pure suite injects fake query results, pending promises, cancellation behavior, lost outer rollback acknowledgement and discard failures. The timeout cases can fail before DDL; their synthetic state is not proof of actual PostgreSQL post-bootstrap rollback. Even the pure tests that use the real driver adapter retain a synthetic underlying factory. Native code currently runs the positive observation and socket guard only. None of these satisfies the separate native/transport trials below.

## Proposed exact source scope

Amend only the existing Stage B four-file ownership:

1. `apps/web/scripts/recovery/canonical-bootstrap-fixture.ts` — a separately validated, fixed fault-trial entry point and private fixed checkpoint/controller receipt support. Keep normal positive behavior/grant semantics unchanged.
2. `apps/web/scripts/recovery/canonical-bootstrap-fixture.test.ts` — strict trial-grant rejection, fixed-stimulus routing and receipt/terminal-state controls. Preserve existing positive/deadline/discard/hash controls.
3. `apps/web/scripts/recovery/canonical-bootstrap.postgres.integration.test.ts` — separately opt-in native trials, minimal real-factory observation/fault wrappers and independently identifiable results.
4. `apps/web/scripts/recovery/vitest.canonical-bootstrap.config.ts` — only finite timeout/discovery/serial lifecycle settings needed for those tests; no broader discovery.

No canonical-driver, installer, collector, catalog-control, runtime, grant module, ledger, migration/schema or original artifact changes. Do not import Vitest into the fixture module or import another test file. A needed shared-driver fix returns for review; no hidden patching of installed packages.

The root-relayed positive539 receipt decision is now PASS. Source authoring still waits for this draft's independent review and root GO, then rechecks exact source/dependency pins. A later approved fault-trial tree must run an unchanged positive control again under its own fresh grant to show normal-path preservation. Do not amend root5's completed artifacts or grants.

## Fixed trial authority and lifecycle

Keep the existing normal grant parser and its exact protocol1 field set compatible. Add a separate trial-purpose grant/parser and fixture-only entry point, proposed `runCanonicalBootstrapFaultTrial`. The trial grant binds the same exact source/dependency/tool/canonical/target/budget fields plus mandatory fixed `trialKind`, this independently ratified trial-plan hash and a fixed trial-profile hash. Purpose is distinct, proposed `slowlane-metadata-bootstrap-fault-trial`. Accept only the four reviewed enum values below, with no caller SQL, callbacks, arbitrary sleep duration, target override or reusable “fault enabled” switch.

Use a separately typed validated trial contract, not a cast of a different-purpose grant into the existing positive grant. A private common validation/execution core may share unchanged structural fields; both public entry points must still enforce their exact purpose, field set, source hashes and authority before acquisition. Root supplies new private grants/pointers and unique run/artifact directories; the old grants stay revoked. Every trial is a separate invocation, not an automatically chained suite with one grant.

All trials acquire the actual dedicated postgres-js3.4.9 reserved session through the unchanged driver, pin PID, capture the independently attested empty baseline, execute all eight original `INSTALLER_BOOTSTRAP_DDL` strings verbatim, and complete the actual post-bootstrap P2/supplemental/internal-FK capture and profile checks before the fixed stimulus. No canonical migration or pgcrypto installation occurs. Record a checkpoint containing original DDL acknowledgements and raw capture hashes. Do not insert fixture execution rows or run append-only controls after the fault stimulus; a trial is not a positive six-control receipt.

The fixed stimulus is a separately granted ordinary SELECT through the actual rollback-only controller, using fixed SQL `SELECT pg_sleep(2)` and reviewed fixed transaction-local timeout settings. This is additional trial SELECT authority, not substitution or rewriting of a collector query or exported DDL. The checkpoint is after bootstrap and before fixture-row/control writes. All subsequent normal mutation is forbidden once the expected failure occurs.

## Four separately classified trials

### T1 — actual PostgreSQL statement timeout

Trial enum `postgres-statement-timeout`. At the checkpoint, set only transaction-local statement_timeout to250ms through a fixed reviewed query, then issue the fixed two-second sleep. Keep the controller deadline comfortably larger than250ms, bounded by its existing15-second statement cap and remaining work/grant allowance.

Require the real PostgreSQL result SQLSTATE57014 identifying cancellation due to statement timeout, with the exact stimulus/query hash, same PID and elapsed bounds. This is server-side statement cancellation; do not falsely claim the controller's `cancelCurrent` branch was exercised. The current controller catches a server rejection separately from its own timer path. Latch HOLD, recover the aborted transaction using actual outer ROLLBACK, require acknowledgement/PID continuity, and discard through the actual latched original discard. Perform independent post-discard inspection as described below.

### T2 — actual controller deadline and native cancellation

Trial enum `controller-deadline-cancel`. At the checkpoint use a bounded transaction-local server timeout of5seconds, then the same two-second sleep with a fixed250ms controller query deadline. Other setup/capture queries retain normal grant budgets. The sleep has to be genuinely dispatched on PostgreSQL before the timer; record the exact owned PID/query and a bounded observer's actual activity observation.

Require the controller's real timer path to request actual `CanonicalSession.cancelCurrent`, and the unchanged driver's real pending-query cancel function to run. Observe actual query settlement/rejection, expected57014, then actual outer rollback/discard and independent baseline restoration. An observer may read only the exact attested target and owned PID/query; it must not cancel anything. If scheduling lets the server timeout win, the query never becomes active, or cancellation/settlement cannot be observed, classify the trial inconclusive/HOLD rather than relabel it as controller-cancel success.

**Exclusive-session contract for T2:** actual `captureSnapshot` rejects every other target session before collection. Preserve that check without exemptions. The observer may connect ONLY after the completed post-bootstrap checkpoint, after both the initial and post-bootstrap captures have finished. The trial pauses before stimulus dispatch until the separately attested observer is ready; this readiness consumes the existing absolute work budget. The observer then polls only the exact recorded main PID/query, with finite statement/poll budgets, while the controller's real sleep/deadline/cancellation runs. It may not connect during any earlier capture.

Choose the narrow fixed T2 exception to the *orchestration sequence*, not to catalog/profile validation: after stimulus dispatch, T2 deliberately performs **no controller-side post-fault capture**, in either normal or failure-cleanup capture branches. It still attempts actual outer ROLLBACK/PID acknowledgement when the session remains usable, then actual latched discard under the shared cleanup deadline. The native harness finally closes the observer and requires its original close acknowledgement; keep that close within the same remaining cleanup allowance, not another20seconds. Only after main-session disposal and observer close are acknowledged may root open the separately authorized independent restoration-inspection connection. No subsequent controller capture is attempted for that trial, and no observer remains during independent inspection.

Record `postFaultControllerCapture: "not-attempted-T2-observer-trial"` and retain `afterRollbackCaptured=false` for the controller; do not invent a captured-baseline flag to satisfy normal positive assertions. The separate root inspection supplies actual raw baseline equality. T2's test evaluates this expected HOLD-specific receipt, actual cancellation/rollback/discard and independent inspection; it does not require or generate a positive fixture outcome. Scope this fixed behavior to the validated T2 enum after its dispatched stimulus. Other trials and the unchanged positive path retain their existing strict session checks/capture sequence. An early failure, observer readiness/close failure, unresolved task or missing observation makes T2 nonpassing/HOLD with target preserved, even if a later inspection happens to find emptiness.

A transparent native observation wrapper may attach settlement/error recording to the exact stimulus promise while forwarding it and cancellation unchanged. It must record real outcomes, not manufacture57014 or a rollback acknowledgement. Keep this distinct from T3's explicitly injected behavior.

### T3 — uncooperative transport settlement/cancellation

Trial enum `transport-cancel-unsettled`. This is **explicit transport-fault injection over an actual PostgreSQL session**, not proof that PostgreSQL ignored cancellation or that a network outage occurred.

Use the real fixed sleep with a real bounded server timeout, proposed500ms. A narrowly scoped native factory wrapper affects ONLY the exact stimulus query object: dispatch the original query, immediately observe its eventual real settlement/rejection, but withhold that settlement from the controller and suppress the forwarded stimulus cancel call. Record both injected actions explicitly. The controller's250ms deadline must therefore enter cancellation/drain handling, exhaust its bounded settlement slice and discard rather than resume rollback/mutation through the unusable session.

The server's500ms timeout remains active; do not disable it or create a long-running PostgreSQL workload. The actual server result and the intentionally hidden controller-facing result are separate receipt fields. Pass the real factory's root.end/discard through unchanged, once; do not synthesize its acknowledgement. After disposal, settle/reject and drain the wrapper's controller-facing promise in bounded finalization, recording when it is released. Attach rejection observers immediately to both underlying and wrapper promises. No dangling unobserved promise or query is acceptable.

Require fixture outcome HOLD, cancellation requested but deliberately not forwarded, settlement not observed by the controller inside its allowed slice, no claimed outer rollback ACK, and actual discard status. Independent root inspection can demonstrate the database is empty, but cannot turn this into an acknowledged rollback or successful collection. If the wrapper cannot be implemented within the actual `PostgresJsFactory`/`CancelableQuery` contract without modifying the driver, HOLD for a separate source decision.

### T4 — lost controller-facing rollback acknowledgement

Trial enum `transport-rollback-ack-lost`. This is **explicit transport acknowledgement injection**, not actual wire loss and not a failed PostgreSQL rollback.

After the genuine post-bootstrap checkpoint, trigger a fixed labelled fixture failure before further mutation. On the exact outer ROLLBACK only, a native factory wrapper dispatches the original SQL unchanged and observes its actual server completion, then rejects the controller-facing promise with a static injected error instead of delivering the acknowledgement. Do not inject the failure at the initial pre-bootstrap read-only ROLLBACK or SAVEPOINT operations. Match the documented checkpoint/phase and exact reserved PID, not a broad every-ROLLBACK interceptor.

Require controller outerRollbackAcknowledged=false, HOLD, terminal/unusable session and actual latched discard. Record the underlying server completion separately from the deliberately withheld controller acknowledgement. No further SQL may run on the uncertain controller session; independent root inspection happens on a fresh separately attested connection after disposal. A restored baseline does not retroactively change the controller ACK field. Never generate a success index, installer reference or adopted state for this trial.

## Observable assertions and honest trial receipts

Each native test can PASS only by proving its expected fixture HOLD and exact trial-specific predicates; distinguish test PASS from fixture success. Unexpected success, arbitrary SQL error, pre-bootstrap failure, skipped stimulus, different backend, missing expected cancellation/settlement observation or an incomplete cleanup is not a passing fault trial.

Retain new write-once trial artifacts with exact source/grant/profile/query hashes, target identity, DDL checkpoint, actual raw captures, event timings, native server SQLSTATE where observed, injected behavior flags, controller-observed outcome, actual rollback/discard acknowledgement and limitations. Trial indexes hash persisted file bytes with sha256/byte lengths; apply539's corrected terminal file hashing. The private independent-inspection receipt is a separate root artifact. No inferred fields or synthetic hashes may stand in for absent observations.

For T1/T2 require outer rollback ACK and independent baseline equality. T1 retains its normal controller post-rollback capture; T2 explicitly omits that capture to preserve exclusive-session validation while its observer is active, as specified above. Require T2 observer close ACK before independent inspection, and retain the truthful controller capture-not-attempted fields. For T3/T4 require controller rollback unacknowledged, actual discard handling and independent database inspection; keep uncertain cleanup/state distinctions even if subsequent inspection finds emptiness. Never rewrite old root2/root3/root4/root5 artifacts. No failure artifact is promoted to a positive observation merely because cleanup succeeded.

## Fresh root grants, target identity and independent restoration

No trial may overlap round9, retention or another native/heavy task. Root5 is now reported complete; its historical artifacts/grant remain preserved. Root alone reserves the next window. Use the existing fixed Stage B target name because the unchanged fixed-target guard has no arbitrary database-name API. Reuse is permitted only after root independently proves exact emptiness, correct OID/owner/profile and no leftover active session, captures new raw baseline evidence and issues a fresh trial grant. Root may instead explicitly preserve an uncertain target under an owned hold name and create a fresh fixed-name database; that administrative action needs its own concrete root decision/history receipt. Do not reset/drop an uncertain database or silently reuse a prior grant/baseline.

Before any trial connection, verify clean reviewed four-file source, exact inherited dependency bytes/source pins, Node24.22.1, pnpm12.14.0, postgres-js3.4.9, Drizzle/Kit/lockfile and canonical0000–0012 prerequisite hashes. Canonical files remain read-only prerequisites. Keep normal strict URL/private-file/path/source/expiry guards. Root binds actual database name/positive OID, session/current role and owner, PG180006, raw server CIDR/port and postmaster identity, and the exact empty public/plpgsql/Drizzle-free profile with pgcrypto merely available. Do not confuse server NAT identity with the literal client127.0.0.1:55432 endpoint.

Root independently captures raw P2/supplemental/original-ledger absence before the execution grant and stores the resulting hashes. After disposal, a separately authorized read-only inspection on a fresh identity-checked connection recollects the same real observations, including internal-trigger absence. Require exact raw inventory/supplemental/original-ledger hash equality and absence of installer/fixture objects. Record observed sessions and prove the trial PID no longer remains active. The controller's own capture is useful corroboration, not independent root inspection. Never assert that closing a client proves rollback.

## Finite budgets and resource safety

Retain cap maxima connect10s, lock3s, statement15s, capture30s, control20s, total normal work including artifacts180s, artifact10s and one separate cleanup20s. Each trial gets its own grant/run/session and absolute monotonic work/cleanup deadlines. Fixed250/500ms and5-second settings are reviewed trial-specific reductions, never unrestricted caller values. Budget observer/inspection work explicitly; independent post-run inspection gets its own bounded read-only allowance rather than extending mutation authority after expiry.

All dispatch, lazy query await, cancellation, drain, discard and artifact writes check remaining absolute allowance immediately beforehand. Preserve an actual discard reserve during T3 drain; do not spend all cleanup time waiting on the deliberately uncooperative wrapper. Use the latched original discard promise: no second closed-session no-op may become an ACK. Release fault gates and drain pending promises in finally even when earlier checks fail. Restore exact socket/fetch/global descriptors and configuration. If cleanup expires or disposal remains unacknowledged, preserve target and HOLD with explicit uncertainty; do not start SQL or a fresh success path afterward.

No global catalog locks, role/application-name cancellation sweeps, pg_cancel_backend of arbitrary sessions, disabling triggers/constraints, DDL rewrites or replication-role changes. The only extra SQL is the fixed reviewed checkpoint SELECT/transaction-local timeout settings and exact owned identity/activity inspection. Native Socket.prototype guards permit only the granted endpoint; count/reject provider HTTP/fetch attempts. If an emergency cancellation ever becomes necessary outside the query's native cancel handle, stop for a separately reviewed exact owned-PID/backend_start/target/role/application/query authorization; this plan does not grant one.

## Required source and release review

Pure controls validate strict distinct-purpose grants, no trial on normal grants, every fixed checkpoint/enum, no arbitrary query path, phase-specific ROLLBACK interception, honest native-versus-injected receipt fields, terminal denial, wrapper release/drain/discard bounds and unchanged positive dispatch/hash behavior. Explicitly test observer creation only after the completed bootstrap checkpoint, T2's cancellation despite capture suppression, both post-fault capture branches remaining undispatched, original observer close acknowledgement before independent inspection, and failed/expired observer close retaining HOLD. The ordinary positive/T1 captures must still reject another target session; there is no observer-PID exemption. These complement the existing36 pure controls; they do not replace actual native trials.

Independent plan PASS and root's exact four-file amendment GO precede isolated Luna high work. Fresh full source review and proper pure/type checks precede any new execution. Root then conducts separately granted positive preservation control and each fault trial in its coordinated window, followed by independent receipt/inspection review. Expected HOLD trials must not be counted as positive bootstrap observations. Stage B positive receipt acceptance, runtime projection/admissibility, installer infrastructure approval, registered execution, generation and adoption remain independent gates. No automated approval follows from completing this matrix.

This action writes only this new draft plan. No source edits, commit, tests, database/provider/network operations, installs, target/grant creation or schema reservations occurred.
