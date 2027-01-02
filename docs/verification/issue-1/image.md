# AI Studio still images

Partial evidence for [#402](https://github.com/f1shyfang/pitstop/issues/402) and #1 Creative-C09, Creative-F01 and CREATIVE-AC15. The tested source was [92c6030b](https://github.com/f1shyfang/pitstop/commit/92c6030b11e3281636199aeff78d332b4ff4c92b). Configured generation and output provenance remain blocked.

## Isolated browser run

The [verification launcher](../../../.cursor/skills/verify-slowlane/SKILL.md) copied clean tracked source into a disposable checkout. The run used Node 24.22.1, pnpm 12.14.0, PostgreSQL 17.12 with pgvector 0.8.0 and the default Clerk-only profile. The temporary launcher preserved Cloud proxy and CA settings for development Clerk. No producer fixtures, AI credentials, storage credentials or workers were enabled.

An early Doctor probe timed out during cold compilation. After readiness, Doctor verified the owned listener, landing page, 52 migrations and zero workspaces. The focused Studio driver used Chromium, the real development sign-in form and the app's bootstrap POST. A temporary extension captured narrow-screen keyboard navigation and read the workspace capabilities before and after saving.

| Action | Observed result |
| --- | --- |
| Create and rename an owner workspace, switch between two workspaces through the sidebar and Settings, then reload | The original selection survived reload. Its identity GET matched the workspace of the saved creative. |
| Open AI Images from the catalog and the Studio card | Both reached `/studio/create/ai?tab=images`. The workspace capabilities GET returned `ai:image` with `available: false`, empty models and options, and “Image generation is not configured for this workspace.” |
| Fill the draft at desktop size, resize to 375 × 812 and Tab from Draft title | Focus moved to Prompt and then Save draft. Their right edges were at 327 and 144 pixels within a 375-pixel document. The accessibility snapshot exposed the unavailable reason, disabled Get current quote and “No generation job”. There were no configured model options to exercise. |
| Click Save draft at narrow width | The sole Creative write was a variants POST returning 201. Save a new draft revision appeared. The capability object was identical and Get current quote stayed disabled. |
| Search Library by title, filter to Image, search for an absent term, clear, reopen, reload and reopen again | The draft remained visible under the Image filter. The absent term returned “No saved drafts”. The saved title returned after clearing. The Library tab and the list and variants GETs recovered the same draft and prompt. |

Read-only SQL against the owned cluster found zero variants before the save and one afterwards. After reload, the workspace, creative and variant IDs, complete draft input, lifecycle and version matched the authenticated API reads. The variant remained a version 1 draft with no submitted input or result manifest. Both job fields in the API were null.

Before save, after save and after reload there were zero quotes, jobs, job events, generation receipts, media rows, media effects, generated-output allocations and Pilot storage effects. Declared media bytes totaled zero. There was no queued work to age or output to measure. These counts cover only this isolated draft path.

The harness passed bootstrap, workspace creation and selection, Studio discovery and draft/Library checks. It recorded no browser page errors. Its overall exit was 1 because the separate private video preview required a producer fixture that was deliberately off. Unrelated journeys were excluded. Clerk fixture cleanup passed before local cleanup. The owned app and cluster stopped, scratch disappeared and evidence remained outside Git, including the Doctor record, action log, narrow and saved screenshot/ARIA pairs, API comparisons and SQL counts.

## Controlled recovery tests

The required OpenAI provider suite passed 9 tests. It checked one forced image tool call, response identity, tool pinning, call cardinality, opaque lookup and cancellation handles, oversized or mismatched output rejection and reference validation. An ambiguous submit returned unknown without automatic resubmission. HTTP responses were controlled.

The following additional suites passed 121 tests across eight files. Run from the repository root in Bash.

```bash
pnpm --filter @repo/web exec vitest run --maxWorkers=2 src/modules/creative/{application/generation-jobs,presentation/{generation-handlers,runner-handler},infrastructure/{generation-recovery,output-materializer,postgres-generation-repository.cleanup.pglite,generated-output-terminal-evidence.pglite,generation-billing-adapter}}.test.ts
```

With PGlite and controlled provider, billing and materialization boundaries, fresh repositories and runners reconciled ambiguous reservation, submission and capture without duplicating those operations. The stored manifest matched the fixture's version, checksum, 1,024-byte PNG metadata and Brand snapshot. Output verification preceded capture, and lookup confirmed settlement. Definitive failure released credits. Revocation quarantined the output. Separate tests covered re-quoting for retry, cancellation of local rendering, exact-version cleanup, retained quota on uncertain deletion and bounded runner counters.

These tests cannot establish a configured provider cancellation, a real output byte count, a billed action or queue age under load.

## PostgreSQL settlement and recovery

The standard web shards skipped the two suites below. A separate run at [d43c7917](https://github.com/f1shyfang/pitstop/commit/d43c791785601165b432c07041498809d6dce9a9), with only this report added to the tested source, passed all 25 tests. The run supplied `CREATIVE_TERMINAL_TEST_DATABASE_URL` and `PILOT_GENERATED_OUTPUT_TEST_DATABASE_URL` for a fresh loopback PostgreSQL 17 test database. It used no application database or live provider.

```bash
pnpm --filter @repo/web exec vitest run --no-file-parallelism src/modules/creative/infrastructure/generated-output-terminal.postgres.integration.test.ts src/modules/billing/infrastructure/pilot-generated-output-quota.postgres.integration.test.ts
```

The Brand reference edit used controlled OpenAI HTTP, storage and media probes. The adapter submitted one edit. PostgreSQL held one dispatch intent, one provider observation and one media record. Preparation, quote and job input snapshots and hashes agreed. The stored reference version and provider model matched the fixture. The signed object claim matched the workspace, job, checksum and four synthetic JPEG bytes. It contained no storage version ID. The fixture captured seven credit units, committed reference plus output bytes and left zero bytes held. These are fixture values only.

An unresolved write stayed pending across claims. Recovery rejected stale evidence and deleted only the exact late version. Interrupted cleanup reused its committed deletion receipt. A late dispatch acknowledgement retained the original holds. The ledger rollback test reversed the byte transition when credit settlement failed. The run stopped the separate cluster and removed its data directory.

## Remaining acceptance

[PR #452](https://github.com/f1shyfang/pitstop/pull/452) established development sign-in for #363. [PR #150](https://github.com/f1shyfang/pitstop/pull/150) covered capability display with controlled responses. [PR #440](https://github.com/f1shyfang/pitstop/pull/440) covered simulated multipart recovery and [PR #495](https://github.com/f1shyfang/pitstop/pull/495) checked decoder configuration before SDK loading. None supplies the missing private media or generation evidence.

1. The [#394](https://github.com/f1shyfang/pitstop/issues/394) verification owner needs approved isolated storage, a decoder and owned image/video inputs to document upload, exact version, reload, access denial and cleanup in `media.md`.
2. The development environment owner must separately authorize a specific image model, bounded allowance and owned inputs, and provide an isolated way to run that configuration. The default launcher excludes media credentials and workers. Do not infer approval from configured secrets or a Relay opt-in.
3. With those prerequisites, repeat keyboard and narrow-screen checks on the configured model options. Review the quote and approve one owned request. Reload its output and compare the original input, model, job, receipt, immutable object version, checksum and measured bytes against persisted provenance, action and quota records. Check controlled cancellation, retry, restart and uncertain settlement within the authorized bound. Record sanitized queue age, cleanup lag and outstanding holds. Stop on ambiguity before any duplicate submission. Retain evidence and clean up owned fixtures before independent review.
