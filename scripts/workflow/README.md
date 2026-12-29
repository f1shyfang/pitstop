# Technical content workflow

[Product epic #15](https://github.com/f1shyfang/pitstop/issues/15) tracks acceptance. The [manifest](manifest.json) pins three points in the history. `track_base` is the merge of [#231](https://github.com/f1shyfang/pitstop/pull/231), `wave_baseline` is the original verified main at `12bfbcbf`, and `baseline` includes the nine follow-up merges through #266. The [pilot review](pilot-review.md) describes the integration checks and remaining decisions.

[Checkpoint JSON](checkpoint.json) records branch heads, PRs, file lists, input hashes and verification. **Both generation modes remain off by default.** The [Wave 2 operator checklist](staging.md) requires separate staging evidence and named decisions. Publishing and release remain deferred.

## Launch parallel lanes

Review the prompts and plan before starting workers. The [example](lanes.example.json)
uses documentation tasks and demonstrates reservations without authorizing SQL edits.
Planning reads the local origin/main ref and writes nothing. A real run fetches main,
creates sibling worktrees and starts `codex exec` with the [preamble](lane-preamble.md)
and each task. Run only trusted plans and code. Workers need a configured Codex CLI,
authenticated GitHub CLI (gh) access to f1shyfang/pitstop, Git, the local toolchain and permission to push and open PRs. The launcher
does not override the configured sandbox or grant provider access.

```sh
python3 scripts/workflow/launch.py scripts/workflow/lanes.example.json --dry-run
python3 -m unittest discover -s scripts/workflow -p test_launch.py
# When authorized to start workers, push and open PRs
python3 scripts/workflow/launch.py path/to/lanes.json
```

Use a unique `id` and `MichaelF/<name>` branch per lane. Resolve `prompt` relative
to the JSON file. List prerequisites in `depends_on`. Successful dependencies
unblock scheduling but do not change the pinned base. Use repository-relative
`write_boundary` globs. A single `*` matches within a path component and `**`
matches zero or more components. An optional `migration_range` is an inclusive
pair of integers within 63–66. Already applied and overlapping numbers are
unavailable. Main already owns 0063 through 0065. SQL, journal and snapshot paths need
explicit coverage in the write boundary. Register each new SQL tag in the
journal. Name new snapshots by appended journal index, preserving base snapshots.

At most eight `fast` or `default` workers and three `native` or `all` workers
run concurrently. The worker's supplied `--check` command records the clean
head and runs default CI for fast and default lanes, default plus native
for native lanes, and the combined --all suite for all lanes. Docker-backed checks reserve three
container slots for their largest parallel group. The shared `container_cap`
defaults to nine and includes running containers at admission. Reservations
are conservative while other groups are active. If unrelated containers leave
too few slots, free capacity before resuming. Native and all CI runs share a
lock because schema parity needs port 55507. External Docker clients and
commands outside the launcher do not participate in its locks.

Inspect `../pitstop-state/<id>/report.json` for the head, changed files, checks,
independent policy result and blockers. The same directory holds `worker.log`,
`ci.log`, `native.log` (native lanes) and `policy.log` when those steps ran. Keep raw logs private. The
coordinator compares the clean local commit with the pushed branch, checks
ownership and reruns `./tools/ci/pr.sh --only policy` on that revision.
Workers can edit files before these checks run.

Run the same command again to resume. It reuses `../pitstop-<id>` without
resetting changes. Verified results require intact evidence, matching inputs
and the same clean pushed head. Both fresh and cached results require an
open PR from that branch and head to main in f1shyfang/pitstop. The report
records its URL. Resolve any branch divergence before retrying.

## Wave 0

The reviewed PR was already merged. Its edits preserve omitted fields under the version guard. Replay loads current variants in the original context and checks the recorded child. Retirement retains workspace identity and Social write checks after Dataset revocation. Retrieval applies exclusions before ranking. Worker changes rotate queue priority and failed receipts, with historical settlement limited to approved verifier identities. Follow the [runbook](../../docs/social-generation-runbook.md) and record approved prior identities before model rotation.

The detached gate verified ancestry, runbook controls, TypeScript and 80 tests including native PostgreSQL and pgvector. The local journeys simulate Clerk and model calls. They supply no live acceptance.

## Wave 1 kickoff briefs

The evidence below describes the original merged wave. See the [pilot review](pilot-review.md) for later work on PostgreSQL 18, PDF review, Studio and evaluation.

Each linked brief specifies the isolated branch, exact write boundary, tasks, local verification and handoff. The model and reasoning fields are dispatch hints. The Python runner has no model client.

| Track | PR | Local evidence and remaining decision |
| --- | --- | --- |
| [A · Studio reference review](briefs/A.md) | [#235](https://github.com/f1shyfang/pitstop/pull/235) | 31 tests. Duplicate source IDs fail preview, and exclusions require fresh quotes. Curator tools remain separate. |
| [B · LinkedIn validation](briefs/B.md) | [#236](https://github.com/f1shyfang/pitstop/pull/236) | 48 web tests. The v2 prompt has a distinct health and settlement identity. The versioned checker still needs live evidence. |
| [C · Quality scoring](briefs/C.md) | [#238](https://github.com/f1shyfang/pitstop/pull/238) | 6 tests and a synthetic CLI rehearsal. Exported plans no longer share mutable scoring data. No live quality score. |
| [D · Brand Kit review](briefs/D.md) | [#240](https://github.com/f1shyfang/pitstop/pull/240) | 26 tests. Invalid fields and unassessed ratings are rejected. Trusted PDF and website fixtures only. Production PDF ingestion remains open. |
| [E · LinkedIn outbound](briefs/E.md) | [#241](https://github.com/f1shyfang/pitstop/pull/241) | 65 tests. Partial sequences and invalid attempt histories are rejected. PostgreSQL 17 passed all 49 prefixes. PG18 catalog differences from 0035 and outbound service integration remain open. |
| [F · Industry profiles](briefs/F.md) | [#239](https://github.com/f1shyfang/pitstop/pull/239) | 4 tests including literal phrases and multiplier claims. UI integration remains open. |
| [G · Guido suggestions](briefs/G.md) | [#242](https://github.com/f1shyfang/pitstop/pull/242) | 46 tests including the outgoing library question limit. The chat suite emitted a TimeoutNaNWarning. |
| [H · Dataset acceptance](briefs/H.md) | [#237](https://github.com/f1shyfang/pitstop/pull/237) | Documentation diff and 4 separate dataset evaluator tests. Both platform scorecards await held-out evidence, costs and rights signoff. |

## Original Wave 0 and Wave 1 verification

The DAG verified the original gate and all eight reviewed heads. A second run with eight workers produced byte-identical reports. The coordinator passed TypeScript and 26 web tests. The product branches changed 51 files, with no edits to the lockfile or the shared Social contracts file.

The initial native PostgreSQL jobs used the assembled drafts. After the fixes, the three PostgreSQL 18 web shards ran with [#234](https://github.com/f1shyfang/pitstop/pull/234) and [#233](https://github.com/f1shyfang/pitstop/pull/233) included. The identity suite ran separately on its required loopback address. The refreshed native Brand suite passed 363 tests, with three conditional skips. The metrics, research and workspace-rename files passed on dedicated reruns. Two publishing cases and seven media cleanup cases failed during concurrent runs. All nine passed on fresh databases with unchanged time limits. Shared packages passed 101 tests, with six conditional skips. These counts overlap.

After [#245](https://github.com/f1shyfang/pitstop/pull/245) updated Next.js, the final application checkout used its frozen lockfile. Lint, type checking and the production build passed on Next.js 16.5.3. A combined run covering the updated paths and related regressions passed 466 tests with 17 conditional skips. The chat tests still emit a timer warning that also occurs on the original base. The local dataset worker build used a temporary build file with the environment CA mounted as a secret and combined copy layers. No image was published.

The optional public extractor smoke test could not resolve `example.com` on either attempt (EAI_AGAIN). The extractor and its acceptance test are unchanged. Offline website and PDF fixtures passed.

A fresh PostgreSQL 16 database contained 49 migrations, no rollout rows and false defaults for both `creative_social_rollouts.brand_only` and `creative_social_rollouts.rag`. This checks migration behavior only. No staging or production settings were changed.

## Check the merged tree

From a full clone, fetch main and validate the reviewed commits and file contents. Use Git with `merge-tree --write-tree` support and Python 3.10 or later. Run in a clean checkout of the coordinator or its merged revision.

```sh
git fetch origin main
python3 scripts/workflow/run_pitstop_dag.py --check-main
python3 scripts/workflow/run_pitstop_dag.py --check-pilots
```

The first check validates the original receipts, ancestry, ownership and migration journal against the wave baseline. It checks the exact set of reviewed successor files and their Git blob IDs against the product baseline. The second check verifies the [pilot inputs](pilots.json), the SHA-256 digest of the [evidence](pilot-review.md), both parents and the reconstructed tree of each merge, including both edits to `brand-client.tsx`. It rejects reserved changes. Only the coordinator merge may follow, with exactly the listed workflow files matching this checkout.

The commands write `main.json` and `pilots.json` under `../pitstop-state` with the fetched main SHA. The checked-in checkpoint pins the product merge immediately before #281 because the coordinator cannot contain its own merge SHA. Review later changes and rerun CI before advancing the pins.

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

For a fresh implementation from the original split point, skip the fetch loop. Preparation reuses local branches and creates missing ones from track_base. It never resets a worktree. Gate 0 is detached. E has the sole SQL, snapshot and journal reservation for 0062. F reserves pnpm-lock.yaml and the shared Social contracts file. Neither shared file changed. All other writes must match a unique literal file in the manifest.

Provide an isolated local PostgreSQL cluster with pgvector, pgcrypto and permission to create disposable databases. Create the dedicated control databases `test_social_q`, `test_social_w`, `test_social_s`, `test_social_l`, `test_social_a` and `test_social_r2`. Install vector in test_social_q. Set TEST_DATABASE_URL_UNPOOLED privately to the loopback URL for test_social_q with an explicit port and no query string. The runner selects the sibling databases by suffix. Keep all web database settings local. Do not supply provider credentials or staging variables.

```sh
python3 scripts/workflow/run_pitstop_dag.py --run --through 1 --jobs 2
```

Use `--only B` to check the gate and B. Repeat `--only` for additional tracks. All eight become eligible after 0. Budget memory for each concurrent TypeScript process. To delegate implementation, pass a trusted absolute executable with `--worker`. On a cache miss it receives JSON on stdin with node, verified dependencies, input_hash and base. It runs in that branch and must commit its changes. Treat the executable and branch as trusted code. Ownership checks detect out-of-scope edits after execution. Push each verified branch and open a separate draft against main outside the runner. Supply repeatable `--pr A=https://github.com/f1shyfang/pitstop/pull/235` arguments to associate links without rerunning tests. No automatic publication, merge, staging or rollout occurs.

## Resume and inspect

The default state directory is `../pitstop-state`. Each run replaces report.json for the selected scope. Each completed check also writes `<track>/<input_hash>/<track>.json` atomically. Input hashes cover node configuration, pinned base, committed head, upstream input hashes, native fixture port when relevant, runner code and optional worker bytes. Runtime durations and PR links do not invalidate downstream tests. A reused entry must be verified, intact and match the clean tree. Failures, changed inputs, corrupt entries and dirty trees cannot resume as successes. Use a fresh state directory after changing tools or rebuilding fixtures on the same port.

The runner rejects missing targets, skipped tests and nonzero exits. Code tracks run Next type generation, `pnpm --filter web exec tsc --noEmit --incremental false` and the manifest's web Vitest suites. H is documentation-only. Extra checks in the briefs are reported separately. `--through 2` and `--through 3` surface manual blockers and deliberately return nonzero. The checked-in checkpoint is a record of the run, never a cache input.
