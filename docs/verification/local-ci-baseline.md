# Local PR check baseline

On 2026-12-27 UTC, `./tools/ci/pr.sh --all` ran on a clean checkout of
`origin/main` at `a05272742dbbeb2f6cbb9120073dcd7249c74fa2` (PR #343).
It exited **1** with **12 passes and 7 failures** in 2,240 seconds.
GNU time measured a peak resident set of **3,303,776 KiB** (3.15 GiB).
This is the largest process RSS reported by `/usr/bin/time -v`. It excludes
aggregate concurrent memory and Docker VM usage.

Each failure got one `./tools/ci/pr.sh --only CHECK` rerun from the same
clean commit with a fresh frozen install. All installs passed. Times below
are per-check seconds from the runner. Parallel groups overlap. Some reruns
overlapped other checks, and the machine also had competing CPU workloads.

| Check | Initial `--all` | Initial time | `--only` rerun | Retry time | Retry peak RSS (KiB) |
| --- | --- | ---: | --- | ---: | ---: |
| install | PASS | 1s | — | — | — |
| trust | PASS | 0s | — | — | — |
| policy | PASS | 2s | — | — | — |
| lint | PASS | 2s | — | — | — |
| types | PASS | 48s | — | — | — |
| web-1 | FAIL | 38s | PASS | 483s | 1,325,580 |
| web-2 | FAIL | 37s | PASS | 722s | 1,411,964 |
| web-3 | FAIL | 37s | PASS | 960s | 1,431,868 |
| workspace | PASS | 11s | — | — | — |
| build | PASS | 54s | — | — | — |
| core | FAIL | 718s | FAIL | 1139s | 1,288,328 |
| creative-deletion | FAIL | 71s | FAIL | 838s | 1,265,004 |
| research | FAIL | 1182s | PASS | 840s | 578,756 |
| linked-draft | FAIL | 836s | PASS | 742s | 533,528 |
| parity | PASS | 195s | — | — | — |
| social | PASS | 795s | — | — | — |
| biome | PASS | 3s | — | — | — |
| web-types | PASS | 7s | — | — | — |
| worker | PASS | 34s | — | — | — |

## Findings

- **Web shards 1–3 (local CI and Docker Desktop).** All three refused the
  PostgreSQL 18 loopback connection before testing. After Docker Desktop
  enabled host networking, a WSL probe reached a host-network container and
  all three reruns passed. Across the shards, 5,905 tests passed, 1,143
  were skipped and two were marked todo. Check loopback connectivity before
  starting workers.
- **Core (Publishing OAuth and Performance Metrics).** Both attempts
  stopped in the five-minute existing-account OAuth and Metrics group in
  `tools/ci/brand-core.sh`. The first also flagged the 100 ms cancellation
  case in `pilot-oauth-routes.postgres.integration.test.ts`. All 18 tests in
  that file passed on retry, so the case appears timing-sensitive. The group
  still exceeded its budget. Profile database setup and the serial suites
  under controlled load. The later core groups remain unverified.
- **Creative deletion (Creative media recovery).** Docker Desktop remounted
  its CLI during the first run. The old mount reported I/O errors and the
  CLI crashed at Billing database creation. With a working CLI, three of 14
  cases in `generated-output-deletion.postgres.integration.test.ts` failed.
  Recovery after requester removal claimed one job but completed zero
  (line 600). Rollback and outbox restart cases exceeded 90 seconds
  (lines 628 and 673). Investigate cleanup lease expiry and the time spent
  generating captured fixtures. Contention may contribute, but the failed
  recovery assertion needs a separate explanation.
- **Research (Intelligence and Planning).** The first run stopped at the
  15-minute limit in the 22-file canonical workflow group. The stale Docker
  CLI also failed during cleanup. A fresh rerun passed all five groups,
  including Billing and Provisioning. This appears sensitive to contention
  during database-heavy serial tests. Profile fixture setup on a quiet host
  before increasing parallelism.
- **Linked drafts (Publishing and Creative).** The generated media and
  revision group reached its 12-minute limit while setting up and cleaning
  up captured fixtures. Both groups passed on retry. Fixture cost under
  contention is the likely cause. The retry time includes the separate
  publication and settlement group.

## Decision

Hold the other lanes. Five checks recovered on their individual reruns.
Two checks remain red. Prioritize a Publishing and Metrics lane for the
core group and a Creative media lane for deletion recovery. Keep the current
assertions and time limits. Recheck both failures, then rerun the complete
`--all` suite on the reconciled main commit before broad launch.

## Reproduction conditions

- Ubuntu 24.04 on WSL2, 12 logical CPUs and 21 GiB RAM. Node 26.13.0 was
  initially first on PATH. Installed 24.22.1 with nvm and put its bin
  directory first, then verified Node 24.22.1 and pnpm 12.14.0 together.
- Verified Bash 5.2.21, Git 2.43.0, Python 3.12.3, rsync 3.2.8,
  GNU coreutils 9.4, util-linux setsid 2.39.3, procps pgrep and pkill
  4.0.4, OpenSSL 3.0.13, FFmpeg and FFprobe. The host lacked ImageMagick.
  A private mount namespace supplied Ubuntu ImageMagick 6.9.12-98 and its
  libraries at the fixture paths. Install ImageMagick so `/usr/bin/identify`
  and `/usr/bin/convert` are available for future core runs.
- Docker Desktop Linux 29.9.3, Buildx 0.38.1, `unix:///var/run/docker.sock`.
  Docker was paused at preflight and resumed before the database groups.
  The host-network restart left the first mount namespace with a stale
  Docker CLI. Temporary copies of the same Docker and Buildx binaries
  supplied later jobs. Cleanup in core, Creative and research was affected.
  The three stranded test databases were removed explicitly.
- No assertions, time limits or skips changed. No hosted workflow, live
  provider acceptance, publication, release or rollout change was involved.
