# Technical content workflow · 26 December 2026

[Product epic #15](https://github.com/f1shyfang/pitstop/issues/15) tracks acceptance. The [manifest](manifest.json) pins the fetched main revision `a65db8eee687d047122f7c67b77dfcc2c2340e05`, the merge of [#231](https://github.com/f1shyfang/pitstop/pull/231). A later merge of #232 changed Advertising and CI. The eight independent branches still merged cleanly in local merge-tree checks against `bd1cd97f`. Keep the reviewed baseline fixed for this run.

[Checkpoint JSON](checkpoint.json) records branch heads, PRs, file lists, input hashes and verification. **Both generation modes remain off by default.** The [Wave 2 operator checklist](staging.md) requires separate staging evidence and named decisions. Wave 3 stays deferred.

## Wave 0

The reviewed PR was already merged. Its edits preserve omitted fields under the version guard. Replay loads current variants in the original context and checks the recorded child. Retirement retains workspace identity and Social write checks after Dataset revocation. Retrieval applies exclusions before ranking. Worker changes rotate queue priority and failed receipts, with historical settlement limited to approved verifier identities. Follow the [runbook](../../docs/social-generation-runbook.md) and record approved prior identities before model rotation.

The detached gate verified ancestry, runbook controls, TypeScript and 80 tests including native PostgreSQL and pgvector. The local journeys simulate Clerk and model calls. They supply no live acceptance.

## Wave 1 kickoff briefs

Each linked brief specifies the isolated branch, exact write boundary, tasks, local verification and handoff. The model and reasoning fields are dispatch hints. The Python runner has no model client.

| Track | Draft | Local evidence and remaining decision |
| --- | --- | --- |
| [A · Studio reference review](briefs/A.md) | [#235](https://github.com/f1shyfang/pitstop/pull/235) | 30 tests. Review exclusions and fresh quotes. Curator tools remain separate. |
| [B · LinkedIn validation](briefs/B.md) | [#236](https://github.com/f1shyfang/pitstop/pull/236) | 47 web tests and 12 additional environment tests. The versioned checker still needs live evidence. |
| [C · Quality scoring](briefs/C.md) | [#238](https://github.com/f1shyfang/pitstop/pull/238) | 4 tests and a synthetic CLI rehearsal. No live quality score. |
| [D · Brand Kit review](briefs/D.md) | [#240](https://github.com/f1shyfang/pitstop/pull/240) | 25 tests. Trusted PDF and website fixtures only. Production PDF ingestion remains open. |
| [E · LinkedIn outbound](briefs/E.md) | [#241](https://github.com/f1shyfang/pitstop/pull/241) | 63 tests. PostgreSQL 17 passed all 49 prefixes. PG18 catalog differences from 0035 and outbound service integration remain open. |
| [F · Industry profiles](briefs/F.md) | [#239](https://github.com/f1shyfang/pitstop/pull/239) | 3 tests for the standalone module. UI integration remains open. |
| [G · Guido suggestions](briefs/G.md) | [#242](https://github.com/f1shyfang/pitstop/pull/242) | 45 tests. The chat suite emitted a TimeoutNaNWarning. |
| [H · Dataset acceptance](briefs/H.md) | [#237](https://github.com/f1shyfang/pitstop/pull/237) | Documentation diff and 4 separate dataset evaluator tests. Both platform scorecards await held-out evidence, costs and rights signoff. |

The combined 51-file change applied without overlap on the pinned baseline. Web TypeScript and 122 selected tests passed in a separate disposable checkout. These reruns overlap the per-track counts.

## Reproduce

Use the repository toolchain from [development](../../docs/development.md), Python 3.10+ and Poppler's pdftotext. Run from the workflow checkout. Planning is read-only. Use fresh siblings for worktrees and state, or select them with `--trees` and `--state`.

```sh
git fetch origin main
python3 -m unittest discover -s scripts/workflow
python3 scripts/workflow/run_pitstop_dag.py
```

For an existing checkpoint on a clean clone, fetch the reviewed PRs into **new** local branches before preparing worktrees. Use the fixed SHAs from checkpoint.json to avoid testing later PR changes by accident.

```sh
python3 - <<'PY'
import json, subprocess
from pathlib import Path
report = json.loads(Path('scripts/workflow/checkpoint.json').read_text())
for track in 'ABCDEFGH':
    row = report[track]
    pr = row['pr_url'].split('/')[-1]
    subprocess.run(['git', 'fetch', 'origin', f'refs/pull/{pr}/head'], check=True)
    subprocess.run(['git', 'branch', row['branch'], row['head']], check=True)
PY
python3 scripts/workflow/run_pitstop_dag.py --prepare --through 1
for track in 0 A B C D E F G
do
  (cd "../pitstop-tracks/$track" && pnpm install --frozen-lockfile) || exit 1
done
```

For new work, skip the fetch loop. Preparation reuses existing local branches and creates missing ones from the baseline. It never resets a worktree. Gate 0 is detached. E has the sole SQL, snapshot and journal reservation for 0062. F reserves pnpm-lock.yaml and the shared Social contracts file. Neither shared file changed. All other writes must match a unique literal file in the manifest.

Provide an isolated local PostgreSQL cluster with pgvector, pgcrypto and permission to create disposable databases. Create the dedicated control databases `test_social_q`, `test_social_w`, `test_social_s`, `test_social_l`, `test_social_a` and `test_social_r2`. Install vector in test_social_q. Set TEST_DATABASE_URL_UNPOOLED privately to the loopback URL for test_social_q with an explicit port and no query string. The runner selects the sibling databases by suffix. Keep all web database settings local. Do not supply provider credentials or staging variables.

```sh
python3 scripts/workflow/run_pitstop_dag.py --run --through 1 --jobs 2
```

Use `--only B` to check the gate and B. Repeat `--only` for additional tracks. All eight become eligible after 0. Budget memory for each concurrent TypeScript process. To delegate implementation, pass a trusted absolute executable with `--worker`. On a cache miss it receives JSON on stdin with node, verified dependencies, input_hash and base. It runs in that branch and must commit its changes. Treat the executable and branch as trusted code. Ownership checks detect out-of-scope edits after execution. Push each verified branch and open a separate draft against main outside the runner. Supply repeatable `--pr A=https://github.com/f1shyfang/pitstop/pull/235` arguments to associate links without rerunning tests. No automatic publication, merge, staging or rollout occurs.

## Resume and inspect

The default state directory is `../pitstop-state`. Each run replaces report.json for the selected scope. Each completed check also writes `<track>/<input_hash>/<track>.json` atomically. Input hashes cover node configuration, pinned base, committed head, upstream input hashes, native fixture port when relevant, runner code and optional worker bytes. Runtime durations and PR links do not invalidate downstream tests. A reused entry must be verified, intact and match the clean tree. Failures, changed inputs, corrupt entries and dirty trees cannot resume as successes. Use a fresh state directory after changing tools or rebuilding fixtures on the same port.

The runner rejects missing targets, skipped tests and nonzero exits. Code tracks run Next type generation, `pnpm --filter web exec tsc --noEmit --incremental false` and the manifest's web Vitest suites. H is documentation-only. Extra checks in the briefs are reported separately. `--through 2` and `--through 3` surface manual blockers and deliberately return nonzero. The checked-in checkpoint is a record of the run, never a cache input.
