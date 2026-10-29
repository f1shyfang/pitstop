<!-- Remote snapshot: MichaelF/slowlane-advertising at d899240c1e76461ba96641498ed2fc594751c7dc; pending independent verification. -->

# Advertising recovery handoff — 2026-10-26

Status: RECOVERY HOLD. Not complete, not approved for integration. Docs-only checkpoint; no new feature phase.
Repository: f1shyfang/fastlane-proj
Branch: MichaelF/slowlane-advertising
Confirmed runtime/code SHA: 4c91818fa4bb030c57a3ec597519f3af18354cdb
Runtime tree SHA: 0fac5297947f844e6c7bbfd76710665f1b30ff71
Handoff commit SHA: the coordinator reports the full containing commit SHA after publishing and independently verifying the remote ref. This file cannot embed its own content-addressed commit ID.

## Recovery access and authority

- On this recovery turn, harmless exec_command("pwd") failed: "No usable execution environment is available. Wait for an environment to become available before using this tool." No checkout status or unpublished local files could be inspected.
- GitHub connector reads work. The runtime commit, its parent f960b57408e4cc184401139ed9e2c3424bddac9c, tree, current source files and checkpoint document were fetched at the exact code SHA above.
- No task-usage/quota/capacity inspection tool is exposed in the current tool registry. No remaining quota number is known.
- Do not create replacement chats, overlapping writers, force pushes, delete branches/worktrees or archive anything. Root retains Billing/Publishing composition ownership. This handoff changes only this document on the existing branch.
- Root integration pin relayed and previously source-read: 8ebb082bd36b2afc8c05270ae981445c58bdb7a9 on MichaelF/slowlane-integration-draft. Root correction pin relayed: a88fbf1 (full SHA not supplied in this handoff); final Billing quote fixture de6ddba is root-owned. Do not duplicate its fixture/schema corrections.

## Confirmed pushed source versus unavailable work

The code SHA includes migration 0008; Advertising domain, repositories, provider/OAuth core, durable reviews/steps/operations, bounded runner and internal authenticated job route, private-image boundary, draft UI component and minimal Settings entry patch. Exact tree inspection confirms user API wrappers for campaign draft/hierarchy CRUD, creative-assets, campaign reviews, campaign launch and operation status. It does NOT confirm activation-review/activation, OAuth callback/connect/account lifecycle HTTP wrappers: those paths are absent at this pin.

Three resume commits are recoverable from GitHub:
- e902f418d01e93e0ae0de5b687dadc672c1f2560: review limit propagation, campaign parent binding and activation snapshot guards; partial terminal authorization changes.
- f960b57408e4cc184401139ed9e2c3424bddac9c: review/launch/status wrappers and removal of default generic Advertising Billing denial.
- 4c91818fa4bb030c57a3ec597519f3af18354cdb: persisted credentialActorId (non-null schema/migration field), OAuth store binding, per-run configured worker credential resolver and scoped terminal lookup. Source was read, not executed. Its security and migration compatibility are NOT independently approved.

The existing implementation-checkpoint.md predates parts of these commits and contains stale statements about missing wrappers/Billing gates. Use the pinned tree and this recovery document to distinguish published source from old narrative.

Unavailable/unverified:
- Original scratch checkout /workspace/scratch/1cad231faea0/slowlane and historical worktrees cannot be inspected. Do not infer that old local commits, shared test merges or files survive.
- Historical local-only reported commits fed5ede, 19cd2af, 173707339a4472f71f18a38ddc672aebcec7ca73 were not independently recovered here. Only their separately verified published equivalents/pins count as recoverable.
- Resume Luna worker explicitly reports later in-memory drafts: owner-scoped OAuth credential reader, fixed-callback state-prefix routing, activation-review handler and confirm alias. None was committed, tested or changed on local files. These are context hints only, not recoverable code.
- The full Settings file was never uploaded: automatic review rejected it for unrelated UI/personal email outside the narrow grant. The published settings-entry.patch is a proposed two-hunk import/Integrations ad-account change, not proof it is integrated or browser-verified.

## Workers and model provenance

Planning author and independent planning reviews: GPT-6.1 Sol medium. Earlier Luna planning draft was superseded and retained only as input. Implementation: GPT-6 Luna high. Independent implementation source review: GPT-6.1 Sol medium. No model substitution authorized.

Historical planning/implementation/operations/code-review workers are no longer live/recoverable as execution processes after the environment interruption; their published source and transcript evidence survive. On resume, there were no live previous workers, so resume_implementation and resume_review were started in this same coordinator chat.

At this safe checkpoint, resume_implementation finished its published commit, confirmed no later GitHub writes and no local file changes, and is holding. Its in-memory drafts are listed above. resume_review completed source feedback; no test process is running or claimed recovered. No worker was restarted or interrupted during an in-flight tool for this handoff.

Observed model blocker: the fresh Sol medium reviewer had one "Selected model is at capacity. Please try a different model." failure. It was retried using the SAME model and returned source guidance/review. This does not establish current spare capacity. Terminal/environment unavailability remains the concrete execution blocker.

## Independent review and pending findings

Last independently reviewed Advertising code SHA: e902f418d01e93e0ae0de5b687dadc672c1f2560.
Reviewer: resume_review, GPT-6.1 Sol medium. Verdict: PARTIAL FIXES, changes required; no completion approval; source-only, no tests.
Verified there: activation evidence no longer reaches the adSets crash, review carries three budget limits, confirmation checks review campaign parent, fabricated review Billing denial removed.
Remaining there: terminal paths still used current-owner/mutable account/provider prerequisites, dispatch Billing default denial, production credentials and missing workflows/UI.

f960b57408e4cc184401139ed9e2c3424bddac9c and 4c91818fa4bb030c57a3ec597519f3af18354cdb claim to address several of those findings but have NOT received independent new-commit review or execution. In particular review:
1. Genuine advertising.jobs.run capability, narrow terminal claim/heartbeat/finish/quarantine/read authorization; immutable operation/review/provider/account binding and live lease/fence. No generic membership bypass, new commands or redispatch after revocation.
2. Persisted credentialActorId is used in terminal lookup; ordinary getCredential source still derives binding from request.actorId. Verify all normal worker/Performance paths use the authoritative OAuth credential owner, including other owners/ownership transfer. Do not infer closure from adding a column.
3. The new NOT NULL credential_actor_id column changes migration 0008. Reconcile root's already-applied baseline/fixtures without rewriting or duplicating root-owned corrections; no migration has been executed for this source.
4. Production credential read uses Publishing scoped and durable APIs. Verify authorization/transaction boundary and payload/keyring binding against the CURRENT root-owned Publishing source before integration.
5. Finish explicit activation HTTP/UX, OAuth/account lifecycle persistence/routes/UX, fresh account access at attachment, local-first disconnect and truthful remote-delivery consequences.
6. Bind actual private immutable image storage, same-AppTx Creative ready/version constraints, deadline/abort propagation and authoritative Meta image hash. Inspect latest producer source; old Creative syntax/dependency findings may have been fixed by root and must not be blindly duplicated.
7. Finish Performance's actual authorized same-AppTx connection/placement/credential consumer contract and verify no secrets reach clients/audit/errors.
8. Verify reachable UI-to-persistence/review/confirm/results after root applies the narrow Settings patch; existing component is not complete launch UX.

Paid media policy decision: do not debit generation credits or invent a generic Advertising entitlement absent a defined contract. No claim that a paid subscription is verified. Owner authority, verified account, exact provider budget and explicit confirmations remain mandatory. Root owns any subsequent Billing/Publishing policy/composition changes.

## Test evidence ledger — do not combine these into a current pass

No test, typecheck, migration, browser or live provider command ran in the resumed source-only session or this recovery turn. e902f418..., f960b574..., and 4c91818... are UNTESTED.

| Provenance/source | Exact command available | Result / limitations |
|---|---|---|
| Prior worker checkpoint narrative, preserved at runtime code SHA; actual tested working tree had temporary shared test-merge sources, exact test-tree SHA not recorded | pnpm --filter @repo/web exec tsc --noEmit | Reported passed before source-only resume. Not proof that 4c91818 compiles. |
| Prior worker narrative; provider test tree before newest deadline regression, exact code SHA not recorded | pnpm --filter @repo/web exec vitest run src/modules/advertising/infrastructure/meta-provider.test.ts --maxWorkers=1 --pool=threads | 1 file / 18 passed. No live HTTP. Newest deadline test was not rerun. |
| Prior worker narrative; exact aggregate working-tree SHA not pinned | pnpm --filter @repo/web exec vitest run src/modules/advertising --maxWorkers=1 | NOT GREEN: 59 passed / 1 skipped reported, then worker process exited unexpectedly. Do not count suite passed. |
| Earlier Draft2-era narrative; exact working-tree SHA not pinned | pnpm --filter @repo/web test | Earlier 10 files / 54 passed; not rerun for current source. |
| Earlier environment attempt, source SHA not pinned | pnpm --filter @repo/web typecheck | Blocked by unset DATABASE_URL at environment validation before full typecheck. No production env was used. |
| Root-relayed exact 90203f8ca13b998fd7c0bee743c85b85de66be3f | Full shell command not supplied; root said extracted Advertising tests with installed dependencies | 5 files / 39 passed. Deterministic draft evidence only, not production composition/native/full UI. |
| Root-relayed exact 6db41eb5dbc5d6155c980bfb142d03bc1e0a5aff | Root specified operations-native.test.ts plus 0008; full shell invocation not supplied | Isolated PG18.6, 1 executed / 1 passed: two-client claims, renewal, dispatch reservation and late/stale fencing under fixture workspace lock. Subsequent auth/schema changes require rerun. |
| Prior independent source reviewer at cee964ea6c4a072953e7c3a69bab05a2ac9bdb67 | Exact shell command not retained in transcript | 51 pure/transport tests passed across six suites, with reproducible integration findings; no completion gate. |
| Root-relayed integration 8ebb082bd36b2afc8c05270ae981445c58bdb7a9 + root correctives | Full invocation not supplied | Root reported 507 passed / 1 fixture failure / 65 skipped; last fixture subsequently fixed in root-owned work. This is not a passing final Advertising test result. Root separately relayed Creative 4/4 native, Planning 3/3 native, Publishing OAuth 2/2 and Provisioning embedded 1 pass; these do not clear Advertising. |

Some historical focused PGlite/unit groups passed individually, but combined runs had worker-exit/SIGKILL errors. Shared cloud limit was reported as 8 GiB with about 7.3 GiB used. Do not rerun competing heavy batches or kill other domains' processes. No current PGlite/native pass is claimed.

### Exact proposed rerun commands (NOT executed here)

From repository root on root's isolated integration checkout with installed dependencies:
- pnpm --filter @repo/web exec tsc --noEmit
- pnpm --filter @repo/web exec vitest run src/modules/advertising/infrastructure/meta-provider.test.ts --maxWorkers=1 --pool=threads
- pnpm --filter @repo/web exec vitest run src/modules/advertising/application/operations.test.ts src/modules/advertising/application/runner.test.ts src/modules/advertising/application/server-composition.test.ts src/app/api/internal/jobs/advertising/run/route.test.ts --maxWorkers=1
- pnpm --filter @repo/web exec vitest run src/modules/advertising --maxWorkers=1
- With TEST_DATABASE_URL explicitly set to root's isolated LOCAL database and TEST_DATABASE_NAME=slowlane_backend_20261025: pnpm --filter @repo/web exec vitest run src/modules/advertising/infrastructure/operations-native.test.ts --maxWorkers=1

The native source requires BOTH explicit variables, refuses nonlocal/unsafe database names, checks current_database(), creates a random test schema and independent clients, and never falls back to DATABASE_URL. Inspect compatibility with credential_actor_id and root corrections before running. Missing variables cause a visible skip, not a pass. No production database, live OAuth/upload/activation/spend or deployment is authorized for verification.

## Next bounded package after root's recovery gate

1. Root independently source-reviews 4c91818 against its latest integrated producers/corrections, especially credential ownership and narrow terminal authority; reconcile migration/fixtures once, in root's ownership.
2. Root runs sequential targeted typecheck/unit/native tests and records exact source pin/command/output. Do not duplicate Billing/Publishing writers.
3. Only after root releases the hold, assign Luna high ONE bounded package: implement/fix the reviewed terminal and credential consumer defects, or wire the missing explicit activation/OAuth routes and UX using verified producer contracts. No overlapping writer. Independent Sol medium review and meaningful root-run tests remain mandatory.
4. Do not call domain complete until all requested backend/UI/runtime paths and review/test gates pass; missing live credentials remain explicit live-proof gaps, not fabricated success.

Recovery hold remains in force after this document is pushed.
