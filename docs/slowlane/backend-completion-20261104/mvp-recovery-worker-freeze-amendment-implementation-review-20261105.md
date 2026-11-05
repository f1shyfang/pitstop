# Independent worker-freeze amendment implementation review

**PASS — actual bounded two-file delta.** No confirmed P1/P2 finding or unmet mandatory amendment boundary. This is source acceptance before a separately authorized fresh run, not live owner-recovery acceptance.

## Exact reviewed bytes

Checkout `/Users/mf/dev/fastlane-grant-recovery-20261105`, HEAD `3e2ce8219b47682d9258f1d190fbcbbc4abe6531`.

- `.cursor/skills/verify-slowlane/scripts/pilot-competitor-recovery.mjs`: SHA256 **`ff29a4b8487fdaf285aea126f598c73cbd21f0e84d4f6d4057781b41e1987b49`**.
- `.cursor/skills/verify-slowlane/scripts/pilot-recovery-lifecycle.py`: SHA256 **`c3c58c1dd1e3e521a9bc1ae77578984279825b1850d37bbf4fb8d48a0b668818`**.

Hashes were checked before and after review. The tracked diff contains exactly these two files. Git status also reports untracked `scripts/__pycache__/`; this is outside the reviewed source hashes, was not touched, and remains Root's cleanup responsibility. No whole-checkout cleanliness claim is made.

Read the complete actual diff and surrounding startup/freeze/reconciliation/cleanup code, the implementation report, my prior seven-boundary amendment review, the seven-constraint stop/reconciliation review, and previously inspected synthetic direct/nested/shared-worker experiment evidence. The experiment demonstrates why SharedWorker appearance must remain blocking even after its destruction; it does not prove actual sign-in worker provenance.

## Mandatory boundaries checked

1. **Before-navigation, continuous discovery.** Existing mutation/page-worker listeners attach while the owned page is blank. startSurfaceObserver precedes testing-token/sign-in/app navigation and checks blank state, no prior requests/workers and no service workers. Page CDP supplies exact target/context identity. Browser target listeners attach before enabling explicit filtered discovery and baseline enumeration. Initial state must contain exactly the owned page and remain healthy/unambiguous. Missing metadata or a discovery failure fails closed.
2. **Unsupported born-then-closed remains sticky.** Shared/service/unknown target types are sanitized to closed type labels, increment unsupported history and set mutationUnknown; destruction only marks the retained record closed. Wrong context, another page/subtype, unknown changed-before-created target, tracking cap and crash also block. Service-worker policy remains blocked and separately observed. No final target snapshot erases this history.
3. **Dedicated identities and inventories.** Exact Page Worker objects are tracked in a WeakMap, with bounded content-free records and close events; duplicate, pre-observer, over-cap or frozen-state birth blocks. Actual target IDs remain in memory only; evidence has bounded indices/type/closed/ownership flags, no URL/title/script content. At blank freeze the current page/service counts must be zero. The bounded CDP checkpoint then requires all observed Worker objects and dedicated targets closed, equal total worker/target births and closures, no live dedicated/shared/service/iframe surfaces, and exact current versus lifetime live-target inventory agreement. Snapshot-only discoveries mark a gap rather than silently filling an authoritative history.
4. **Mutation facts are unchanged.** Removing the blanket dedicated-birth flag does not reset mutationUnknown anywhere. Context request observers, real operation UUID capture, invalid-intent/5xx/response/transport classification and strict unobserved-bootstrap exception remain intact. Closing a worker cannot settle or relabel an actual request. Arbitrary aborted POSTs remain unknown. The code does not claim an empty mutation ledger proves zero GET/all-network traffic.
5. **Stop/readback proof remains mandatory.** Surface completion is an additional gate, not a replacement for existing sole owned page, blank navigation, observer drain, sticky unknown check, exact owned-process stop, listener/process-group/descendant proof, mandatory SQL idleness and zero-session durable readback. Both current and final readbacks carry the surface proof. Genuine session/resumed identity and real recovery UUID/receipt/audit/SQL/reload assertions are unchanged; no fabricated response, worker replacement or forced successful mutation was added.
6. **Observer loss versus intentional shutdown.** Browser disconnect, context close, page/browser CDP session close, crash and failed discovery/checkpoint mark unhealthy/unknown before intentional teardown. I independently read the installed private Playwright client at coreBundle.js:59007–59020: CDPSession emits the actual `close` event used here. Expected shutdown is allowed only after successful final stopped-state verification, no unknown mutation, healthy observation and complete final surface proof. Close failure still marks unknown and preserves/quarantines; an earlier failure cannot authorize fixture deletion just because the browser is being closed.
7. **Independent Python continuation/cleanup validation.** The lifecycle validator requires the expected protocol, explicit true pre-navigation/health flags, nonnegative integer counter types excluding booleans, zero observer loss and unsupported history, worker count <=256, exact matching closure counts, zero live surfaces and inventoryMatch true. Existing frozen-page, request classification/cardinality, actual operation/actor/workspace/grant/slot and stop-hash/DB attestation checks remain. Extra metadata cannot substitute for any required checked field; generated surface metadata itself is a closed local object with no raw browser/error content. The proof remains private and hash-bound through the unchanged writer/handoff.

## Independent safe validation

- Node syntax check: passed.
- Python AST parse only, without lifecycle/control import or pycache generation: passed.
- Git diff whitespace/error check: passed.
- Read and executed the retained pure VM test script against actual extracted helper functions: **13 passed**, covering closed direct/nested inventories, unrelated unknown retention, frozen birth, unclosed worker, shared/service/unknown appearance then disappearance, session close, discovery failure, wrong ownership, unmatched inventories and arbitrary aborted mutation. Synthetic sensitive URL/title sentinels do not enter retained run metadata.
- Independently extracted only Python validate_recorded_proof through AST compilation, without importing/executing lifecycle/control: valid closed nested-worker proof accepted; **18 invalid variants rejected**, including missing pre-navigation/health guarantees, loss/unsupported history, excessive/mismatched counts, live surfaces, inventory mismatch, and boolean/negative/fractional/string counter types.

These pure tests do not exercise actual Chromium target-event ordering, real app/auth worker metadata or native stop timing. That limitation is correctly retained by the implementation report. Missing browserContextId, unexpected target kinds or incomplete close events may cause the next run to fail conservatively; they are not reasons to relax the gates in advance.

## Result and remaining gate

The actual amendment satisfies the narrow design: supported dedicated-worker lifecycle is observable surface state; unsupported execution and actual mutation ambiguity remain sticky. Exact shared-worker protection identified by the synthetic experiment is implemented before app navigation and remains effective after target closure.

A fresh Root-authorized run on the committed exact source pin is still required. Original failed runs, including run04, remain failed; no auth-vendor attribution or owner-recovery acceptance is inferred. This PASS does not itself authorize launch or change the existing run-approval boundary.

No live browser, app, DB, Clerk, provider, process-control/lifecycle, source/index/ref or configuration action was performed. Only this requested report was written; validation used syntax parsing and isolated pure functions.
