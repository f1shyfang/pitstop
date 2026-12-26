# Pitstop pickup at be79ffe5

The work item numbers come from the pickup report. Use `Refs #1` for backend
work and `Refs #15` for product work. Open one PR per track against main. Leave
commercial billing expansion, supplier purchasing, invitation delivery,
advanced administration and LinkedIn outbound deferred. No live provider calls,
production migrations or changes to main.

## Wave 0 findings and risk register

| Item | Evidence at kickoff | Release condition |
| --- | --- | --- |
| [PR #195](https://github.com/f1shyfang/pitstop/pull/195) | Open draft. The earlier false mergeability flag could not be reproduced. GitHub now reports true. The head's CI, Brand Kit native PostgreSQL and Dataset worker image workflows succeeded. | Keep the existing branch. Refresh the merge ref and checks before review. Draft status still prevents merge. No competing Radar edits. |
| #7 Meta | At baseline the file ran 6 portable PGlite tests and left 7 native TODOs. Its partial schema ends at 0008 and the store starts with a null keyring. | Supply an isolated native PostgreSQL fixture with concurrent sessions, native Identity ownership and membership history, a real test vault keyring, and documented approval for Meta protocol, app settings, redirect, API version and confidential flow. No live OAuth credentials in reports. |
| #7 proof | Portable success cannot establish native race or deadline behavior. | Exercise supersession/disconnect, transfer/rejoin/session fences, approved callback, atomic vault rollback, selection replay, statement cancellation and bounded COMMIT/uniqueness races. Assert no partial writes. All seven named native cases must run with zero skips or TODOs. |

### A · MichaelF/research-older-manual-citations · existing PR #195

Read-only triage. Fetch the PR head and merge refs. Compare their parents, merge
base, changed paths and trees. The merge base was `3124a376` with 2 main-only
and 196 head-only commits. The 16 paths changed by #196–197 have no overlap
with the PR diff. GitHub's synthetic merge `e1bd9be0` has parents `be79ffe5`
and `f65c9b5e`. Its tree `ddf3e72304e507db189b678b0256b3c546346c3a` equals
the local merge result. This rules out a current content conflict. The prior
flag's cause remains unknown.

```sh
git fetch origin main refs/pull/195/head:refs/remotes/origin/pr-195 refs/pull/195/merge:refs/remotes/origin/pr-195-merge
git show -s --format='%H %P %T' origin/pr-195-merge
git merge-tree --write-tree origin/main origin/pr-195
git worktree add --detach ../review-195 origin/pr-195-merge
cd ../review-195
pnpm install --frozen-lockfile
pnpm --dir apps/web exec next typegen
pnpm --dir apps/web exec tsc --noEmit --incremental false
pnpm --dir apps/web exec vitest run --no-passWithNoTests src/modules/intelligence/presentation/{manual-citation-access.integration.test.tsx,manual-citation-history.test.tsx,manual-evidence-history.test.ts,manual-evidence.test.tsx,manual-insights.test.tsx,manual-retention.test.ts}
```

The checked merge passed TypeScript and 269 tests across those six files.
The full native suite was not rerun on that tree. Review stale-revision consent,
replacement order, unavailable signed history and unrelated draft survival.
If the tree remains clean, proceed through normal review on #195. If branch
protection requires an update or a real conflict appears, the existing owner
should merge fresh main into that branch, resolve only observed conflicts, rerun
the checks and refresh CI. Avoid rewriting the shared 196-commit history.

### Freeze · MichaelF/social-post-contract · [PR #198](https://github.com/f1shyfang/pitstop/pull/198)

Only `docs/social-post-ports.md` at `4f373350`. Check the three probes, actor
and workspace scope, transaction ownership, recovery binding, canonical key,
action mapping, settlement evidence and unavailable responses against the
existing social types. Run the Wave 0 commands below. Pin revisions in the
manifest before changing this contract. Workers read the pinned document with
`git show 4f373350:docs/social-post-ports.md` and leave that file untouched.

## Wave 1 kickoff briefs

Run the following from the workflow checkout in Bash **when launching Wave 1**.
Use the repository's Node 24.22.1 and pnpm 12.14.0. Read AGENTS.md, the web
instructions and the relevant installed Next.js guide before web changes.
The manifest lists every allowed file. All other paths are read-only.
Commit only owned changes, include reproductions, evidence and outstanding
blockers in each PR and supply its URL to the runner.

```sh
git worktree add -b MichaelF/relay-library-usage ../pitstop-tracks/B be79ffe5
git worktree add -b MichaelF/backend-acceptance-0059 ../pitstop-tracks/C be79ffe5
git worktree add -b MichaelF/creative-render-inputs ../pitstop-tracks/H be79ffe5
(cd ../pitstop-tracks/B && pnpm install --frozen-lockfile)
(cd ../pitstop-tracks/H && pnpm install --frozen-lockfile)
```

### B · MichaelF/relay-library-usage · pickup #2

Own only `apps/web/src/lib/{chat-library,relay-usage,primary-library}.ts` and
their sibling tests. Reproduce X as earliest corpus and LinkedIn as the selected
answer library. Record the workspace for planChat, answer, actual usage debits
and displayed allowance separately. Check follow-up reuse, revoked access,
corpus ties, missing dates, disabled datasets and no corpus. Require the
display to identify the charged scope without leaking revoked citations.
Trace the timer warning to its source and fix the invalid duration if owned.
Keep warning tracing enabled for the rerun. Report any necessary UI or dataset
changes outside ownership as blockers. Do not assume overcharging.

```sh
cd ../pitstop-tracks/B
NODE_OPTIONS=--trace-warnings pnpm --dir apps/web exec vitest run src/lib/chat-library.test.ts src/components/fastlane/chat-library.test.tsx
pnpm --dir apps/web exec next typegen
pnpm --dir apps/web exec tsc --noEmit --incremental false
pnpm --dir apps/web exec vitest run --no-passWithNoTests src/lib/{chat-library,relay-usage,primary-library}.test.ts src/components/fastlane/{chat-library,relay-usage}.test.tsx
```

### C · MichaelF/backend-acceptance-0059 · pickup #3

Own only `docs/slowlane/backend-completion-20261211/backlog.json`,
`docs/slowlane/handoff.md` and `docs/issue-tracking.md`. Compare the 58 commits
since ba038fd9 with each original clause. Preserve 112 IDs, 134 criteria, 46
catalog slugs, historical evidence and deferrals. Map each current claim to a
source pin, verification scope and remaining blocker. Distinguish bounded
implementation from whole-obligation acceptance. Confirm the 46-entry journal
ends at `0059_private_research_observations` and treat 0046 as occupied.
Read journal and migration files only. Reconcile the two open epic references.

```sh
cd ../pitstop-tracks/C
git log --oneline ba038fd9..be79ffe5
git diff --check be79ffe5 HEAD
python3 -m json.tool docs/slowlane/backend-completion-20261211/backlog.json >/dev/null
```

The runner also compares the original IDs and criterion mappings at both commits.

### H · MichaelF/creative-render-inputs · pickup #8

Own only `apps/web/src/modules/creative/domain/format-input{,.test}.ts` and
`apps/web/src/modules/creative/application/generation-jobs{,.test}.ts`. Trace
F03/F04 from validation through persisted job assembly to renderer input.
Assert ordered, versioned media including set members, caption text/style and
Off, audio presence/absence, invalid sources and deterministic replay. Record
any field lost in normalization and block unsupported promises. Keep runner,
persona, provider and shared contracts outside this patch. Distinguish input
evidence from a live render.

```sh
cd ../pitstop-tracks/H
pnpm --dir apps/web exec next typegen
pnpm --dir apps/web exec tsc --noEmit --incremental false
pnpm --dir apps/web exec vitest run --no-passWithNoTests src/modules/creative/domain/format-input.test.ts src/modules/creative/application/generation-jobs.test.ts
```

## Running the DAG

Python 3.10+ and Git with `merge-tree --write-tree` are sufficient for Wave 0.
Run from the checkout containing this script. Fetch the pinned objects first
in a fresh clone. The first command uses PR refs so the objects survive a
branch rename. Update pins deliberately if PR heads move.

```sh
git fetch origin refs/pull/195/head refs/pull/198/head
python3 -B -m unittest discover -s scripts/workflow -v
python3 scripts/workflow/run_pitstop_dag.py
python3 scripts/workflow/run_pitstop_dag.py --run --through 0
```

Default mode validates the manifest and prints the plan without launching work.
Wave 0 checks the pinned merge tree and contract diff. A has no edited files.
For subsequent waves provision one clean worktree per ID at
`../pitstop-tracks/ID` on its exact manifest branch from the baseline.
Use `--trees` to override that parent. The runner verifies committed output.
It never pushes, opens PRs or merges. For example, after Wave 1 work is committed:

```sh
python3 scripts/workflow/run_pitstop_dag.py --run --through 1 --jobs 3
```

For automated execution, pass `--worker /absolute/path/to/executable`. Each
ready uncached implementation node calls this trusted executable in its
worktree with JSON on stdin containing `node`, `dependencies`, `base` and
`input_hash`. It must commit its work there and exit zero. Make the worker
idempotent for retries. A separate Cloud task can instead supply a committed
branch for verification without a worker. Use repeated `--pr ID=URL` for PR
metadata. Local verification is independent of hosted CI and review.

- `--through` selects a wave ceiling. B/C/H and D/E/F/I can run concurrently
  after freeze. E alone may append new SQL and journal entries. F alone owns
  the shared social contracts and lockfile. Preserve applied migrations.
- For J, fetch `origin/main` immediately before running and create J from that
  revision. D/E/F must each have verified implementation changes and matching
  file contents on main, including squash merges. Drift blocks integration.
  Keep their verified worktrees available. J has no dependency on G.
- F and G require an isolated loopback `TEST_DATABASE_URL` such as a disposable
  `slowlane_test_*` database. G also requires `--fixtures PATH`, a private JSON
  object with nonempty evidence references under `native_identity`,
  `vault_keyring`, `meta_protocol` and `confidential_flow`. Review these
  references before use. The file records operator approval and contains no
  keys. Keep the native suite name and execute all seven cases.
- Results go to `../pitstop-state/report.json` and
  `../pitstop-state/ID/input_hash/ID.json` by default. Keep state private and
  outside worktrees. Use one coordinator per state directory. Hashes cover
  the node spec, base, committed head, dependency artifacts and fixture identity.
  Rerun the command to retry failed nodes. Only intact verified artifacts can
  skip work. Use a fresh `--state` directory to force fresh checks after external
  tool or environment changes. A blocked or failed selected node exits nonzero.
