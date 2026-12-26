# Technical content pilot review

The [merged checkpoint](checkpoint.json) covers Wave 0 and Wave 1. The [review plan](pilots.json) identifies a separate set of draft PRs, their exact commits and the combined Git tree used for local verification. No draft counts as merged. Both generation modes stay off. No live provider calls, spending or access changes are part of this review.

## Reproduce the review tree

Use a full clone with the repository toolchain. Fetch the PR heads without checking them out, then verify the base and the review tree separately. Review the commands before running them. They fetch commit objects and reconstruct an index. They do not execute code from the drafts.

```sh
git fetch origin main
python3 - <<'PY'
import json, pathlib, re, subprocess
plan = json.loads(pathlib.Path('scripts/workflow/pilots.json').read_text())
refs = {}
for track in plan['tracks']:
    match = re.fullmatch(r'https://github\.com/f1shyfang/pitstop/pull/([1-9][0-9]*)', track['pr_url'])
    if not match:
        raise SystemExit("Review the PR URL")
    refs[f"refs/pull/{match[1]}/head"] = track["head"]
rows = subprocess.check_output(["git", "ls-remote", "origin", *refs], text=True)
if {ref: sha for sha, ref in (line.split() for line in rows.splitlines())} != refs:
    raise SystemExit("PR heads changed. Review the new commits before proceeding.")
subprocess.run(['git', 'fetch', 'origin', *refs], check=True)
PY
python3 -B -m unittest discover -s scripts/workflow
python3 -B scripts/workflow/run_pitstop_dag.py --check-main
python3 -B scripts/workflow/run_pitstop_dag.py --check-pilots
```

The second check uses a temporary index to apply the exact patches in recorded order. It rejects changes to reserved files, expired inputs, conflicts and a mismatched combined tree. It records path ownership in `../pitstop-state/pilots.json`. A successful result means the pinned code was reproduced. Review each PR's latest head against its pin. Any changed head, target SHA or changed conflict resolution requires a fresh review and verification before merging. Keep the historical checkout available if the base advances.

Use the listed order for reconstruction. The only shared UI file is `brand-client.tsx`. Review the industry profile and PDF changes together. Keep both additions when resolving that file. The PostgreSQL comparison changes affect the disposable diagnostic schema only. No track should change the migration journal, lockfile or shared social contracts.

## Local evidence

| Draft | Checked locally |
| --- | --- |
| [#266](https://github.com/f1shyfang/pitstop/pull/266) | A simulated actor read the exact X subject twice. The test observed no rollout rows, model calls, quotes, holds or ledger changes. Missing configuration and revoked write access blocked the rehearsal. |
| [#267](https://github.com/f1shyfang/pitstop/pull/267) | PostgreSQL 18.7 with pgvector and pgcrypto passed fresh and repeat migration, a 289-table model comparison, two negative controls and the 49-prefix history audit. |
| [#268](https://github.com/f1shyfang/pitstop/pull/268) | 126 tests exercised Brand review, local PDF extraction, corrections and permission checks. This development path requires isolated Linux tools and a specific loopback workspace. |
| [#269](https://github.com/f1shyfang/pitstop/pull/269) | 160 tests covered session-scoped profile guidance and advisory review in Studio. Reload clears the guidance. |
| [#270](https://github.com/f1shyfang/pitstop/pull/270) | 15 dataset tests passed. Both platforms remain on hold even with perfect synthetic inputs. No live quality or cost claim follows. |
| [#271](https://github.com/f1shyfang/pitstop/pull/271) | Six MCP protocol tests used in-memory sessions and storage. No network listener or installed integration. |
| [#272](https://github.com/f1shyfang/pitstop/pull/272) | Six Node tests and visual review covered the 12-second silent 1080p example. |
| [#275](https://github.com/f1shyfang/pitstop/pull/275) | 77 private outbound tests included 25 native cases with fixture credits. Only saved work can resume. No app route, scheduler or live model. |
| [#278](https://github.com/f1shyfang/pitstop/pull/278) | 149 portable tests plus five controlled PostgreSQL 17 scenarios across local runs. Invoked worker ticks directly with simulated HTTP. Lost responses, revocation and cancellation produced no duplicate publication. |

On main `12bfbcbf` the combined product tree `bd93cd38` passed a frozen install, lint, TypeScript, production build and 256 focused web tests with no skips. The focused run used separate loopback databases for social and private outbound. The 108 runnable shared-package tests passed across runs. The dataset infrastructure suite needed one worker after a setup timeout. The dataset worker build used a temporary Dockerfile with the local CA mounted during installation, merged copy layers and an explicit pnpm application directory. Its output stayed local. The PostgreSQL history run passed from scratch after freeing disk space.

Counts overlap with broader CI. These results cover local behavior only. For each separately gated product decision, record who owns it and what evidence they reviewed.

## Decisions requiring people

| Decision | Evidence to collect before making it |
| --- | --- |
| X Brand-only | Use the [disabled rehearsal](https://github.com/f1shyfang/pitstop/blob/ce4826e013c2586be6f45063bd64220e105111a3/scripts/workflow/staging.md#signed-in-rehearsal-with-both-modes-off) first. Record identity, subject, access and read-only evidence privately. A separate decision covers approved calls, spend, settlement, export and rollback. |
| X retrieval | Confirm recording permissions, reconciled cost, two or more eligible examples and quality approval. Repeat with its own budget and prove source revocation and rollback. |
| PDF and website extraction | Have authorized owners correct suggestions against the source. Ask an independent reviewer to count accepted fields, corrections and rewrites. Record unsupported documents and failures too. |
| Industry guidance and Guido | Ask the author to set a default voice, review a questionable claim and change task with an unsent draft. Observe unwanted insertions, lost edits and confusing advisories. Test sending only in a separately authorized session. |
| Private outbound | Use fictional prospects until data rights and permission checks are reviewed. Require a private host, approved pricing and independent evaluation before considering live execution. Never send messages from the rehearsal. |
| Free generator | Compare a sample-only experience with a capped signed-in trial using static examples. Ask what the visitor expects to save and who should fund usage. Require product, Billing and abuse-prevention decisions on eligibility, caps and retention before providing access. |
| Launch clip | Show the single silent concept privately to intended viewers. Ask which feature changed, what they would do next and whether they would use this format for their own release. The illustrated claim is fictional. |
| MCP | Review workspace authorization, allowed facts and draft visibility with owners. Keep scheduling and publishing unavailable. Durable writes need replay protection and a transaction that checks current permissions. |
| Instagram | Ask which reviewed tasks users would delegate and what must stop unattended execution. Verify cancellation, reauthorization and duplicate prevention with controlled providers before considering any live channel. |

Record dates, sample sizes, disconfirming feedback and named decision owners outside Git. Never infer demand, data rights, rollout permission or product quality from synthetic results.
