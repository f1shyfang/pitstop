# Finding eligible images for an Advertising draft

This covers the image picker in Advertising-A5. It leaves copy, destination, live creative validation and campaign delivery as separate obligations. The [eight source hashes](evidence/w07-ready-image-pages/source-sha256.json) identify the implementation and tests at `81c31b0860e833a2e3009392a7f1fd258e33ab98` against `46de2349f6c88bb51ac43d58154ea48e2863c180`.

## Discovery and selection

The previous read stopped after fifty candidates. One image outside the Advertising constraints could fail the batch, hiding other ready images. The picker now requests twenty-five candidates at a time. It exposes a continuation even when an entire page fails the policy. The database scans by descending creation time and ascending asset ID, preserving microseconds in the continuation. The cursor contains the authorized workspace and last scanned position. It conveys no read or write permission.

A query without options keeps the legacy array response. A request with a cursor or limit returns `items` and `nextCursor` with a limit from one to fifty. Duplicate or unknown keys, a different workspace, impossible timestamps including year zero, and malformed cursor fields are refused. PostgreSQL UUID casing is normalized. The current workspace read and Creative's shared row locks, exact versions, dimensions, type and size policy decide what the caller can see. A candidate that is no longer eligible can be skipped. Database errors still propagate. Only the picker uses this filtered result. Saving retains its independent strict authority over the chosen asset and exact version.

Later pages preserve earlier selections. A failed page can be retried without losing the previous rows. A different account or workspace cannot install the previous response. Newly eligible or reordered items can require a refresh because cursors traverse a changing collection.

## Verification

The [log index](evidence/w07-ready-image-pages/log-sha256.json) contains raw and compressed SHA-256 values. The original repository tests failed three cases and the picker failed two. Independent review exposed uppercase UUID and impossible timestamp regressions. Both were reproduced and fixed. The final independent runs passed fifteen SQL probes and thirteen caller checks. Route type generation, TypeScript and scoped Biome completed with three warnings and one informational diagnostic. All 113 portable tests in nine suites passed.

The full PostgreSQL 17 run passed all eighteen tests against the 44-entry journal. The mounted case uses 53 controlled uploads, controlled dimensions and near-equal creation times. Fifty newer ineligible candidates precede three eligible images. Checks cover paging, workspace access, revocation, invalid cursors and omission of storage keys. Earlier filtered runs selected one test and skipped seventeen. A transient extra connection failed a cleanup check on a failing run and blocked a subsequent preflight. Rechecking the allocation showed no remaining session or private schema. The complete rerun matched clean preflight and cleanup.

Storage, identity and client transport are controlled test boundaries. No live browser, Meta activation, provider write, purchase or spend is established here.
