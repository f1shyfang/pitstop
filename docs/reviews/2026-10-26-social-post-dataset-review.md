# Review Record: LinkedIn & X Dataset Handoff

Date: 2026-10-26. Review sequence: original PRD -> corrected PRD revision 2 -> technical specification revision 1 -> dependency-ordered implementation plan. This is a self-review grounded in repository inspection, not an independent audit or stakeholder approval.

## PRD review and corrections

| Severity | Finding in the original issue | Correction |
| --- | --- | --- |
| High | Technical contracts embedded in the PRD were mostly logical recommendations, leaving the next engineer to choose core behavior | Separate product requirements from a standalone spec; provide chosen defaults and identify deployment gates |
| High | Immediate download revocation was promised while bearer signed read URLs were recommended | Authenticate each stream request; explicitly bound revocation to new requests/stream checks and acknowledge delivered bytes |
| High | Partial approval and dataset inclusion were ambiguous | Allow reasoned archival approval but exclude partial/unreadable bodies from v1 embedding/search/export |
| High | A generic rights declaration blurred storage, model processing and downstream reuse | Independent versioned permissions; unknown permission blocks its operation; uploader declaration alone is insufficient |
| High | Reprocessing/editing could overwrite approvals or leave stale results | Immutable revisions, explicit suspension, versioned decisions and audited restoration of unchanged prior revisions |
| High | Deduplication lacked canonical/occurrence semantics and review blocking rules | Preserve occurrences/metrics, keep quote-posts separate, block approval on open candidates and prevent automatic fuzzy merging |
| Medium | Raw recordings could expose unrelated feed content to dataset consumers | Restrict raw evidence to curator+; consumers receive permitted examples/provenance only |
| Medium | Upload time, video offsets and observation/publication time could be conflated | Preserve nullable capture date and raw labels; no unsupported calendar inference |
| Medium | Retention/deletion could leave approved records without supporting evidence | Suspend dependent posts on evidence expiry; erase content-bearing revisions; replay tombstones on restore |
| Medium | Accuracy targets had no reproducible denominator and could ignore detection misses | Fix occurrence matching, held-out corpus, CER treatment of misses, coverage reporting and confidence intervals |
| Medium | Attached-media extraction, thread completeness and two-person review were unspecified | Declare v1 limits, distinguish thread/body completeness and permit self-review for internal v1 |

## Technical specification review and corrections

| Severity | Risk examined | Resolution in the specification |
| --- | --- | --- |
| High | Queue/database double writes could lose work | PostgreSQL job queue; output rows, stage completion and dependent jobs commit atomically |
| High | Expired worker might publish after retry/deletion | Lease token plus run generation/permission fencing and stale-completion rejection |
| High | Model calls cannot be exactly-once across network failures | At-least-once external execution, idempotent committed outputs and conservative spend reservation |
| High | Existing Clerk setup/users table did not provide tenant authority | Persist Clerk-ID memberships with explicit bootstrap; check role/workspace on every route/job |
| High | Drizzle only includes users schema | Expand migration schema discovery and share infrastructure without changing the users slice |
| High | Cached vectors/export snapshots could leak revoked revisions | One eligibility predicate, workspace epochs, final checks and no result cache in v1 |
| Medium | Model/dimension migration could compare incompatible vectors | Model registry, dimension validation and atomic active-model switch after backfill |
| Medium | Media/model failures might restart successful recording work | Immutable artifacts, manifest dependencies, per-post jobs and bounded retries |
| Medium | Operation names lacked actionable API concurrency contracts | Explicit methods/routes, role rules, optimistic versions, idempotency and safe errors |
| Medium | Bulk downloads and duplicate merges had unbounded behavior | Export snapshot invalidation, ordered locks, cycle checks, bounded search/page sizes |
| Medium | Pipeline still needed operational decisions | Proposed defaults are labeled; real provider access, budgets, hosting and retention stay named deployment gates |

Follow-up review added membership/last-admin controls, explicit classification approval requirements, embedding content hashes, workspace query-budget checks and precise box matching. The implementation plan includes tests for each high-severity invariant.

## Readiness and limits

- Documentation is ready for stakeholder review and approval of fixture-backed implementation work. It does not establish production readiness.
- External evaluation still needs permitted recordings, named owners, selected providers and configured budgets. The spike must validate extraction and physical deployment feasibility.
- No real model calls, database extension checks, migrations, throughput measurements or extraction benchmarks were performed during this review. The >=95% goals remain targets.
- Repository inspection, internal requirement/contract consistency, relative links and issue-content round-trip are the verification scope for this documentation update.
