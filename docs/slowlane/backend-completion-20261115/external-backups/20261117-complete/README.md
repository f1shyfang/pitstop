# Complete external source and evidence backup

This is a point-in-time backup of the latest backend work, external proposals, scripts, diagnostics, generated model proposals and verification evidence, captured at 2026-11-17T01:35:48.584345+00:00. It is not implementation approval, migration adoption, a merge or a deployment. Original PASS/FAIL/pending qualifications stay inside each file.

The snapshot starts from backend commit `a7393d6551afea0a81ac4e2d0fc6310c7c865d40` and uses an isolated Git index/backup branch so the main chat can continue without checkout or staging changes. Related worktree committed fixes, pending files and staged/unstaged patches are included; the original worktrees are untouched.

`manifest.json` inventories every captured file/version by original root/path, SHA256, mode and storage location. Byte-identical files already present in the base commit are referenced by exact Git blob/path. Newly needed bytes are saved once under `objects/`; code is text and binary fixtures use `.bin`. Every original path can be reconstructed using the manifest. Related commits beyond the base are also saved as verified Git bundles under the logical `git-state` root. After restoration into a clone containing the base, `git bundle verify /restored/git-state/ALIAS/committed-history.bundle` validates prerequisites; `git fetch /restored/git-state/ALIAS/committed-history.bundle HEAD` recovers the archived commit without checking it out. No external proposal is silently activated in app source.

Captured current files: **6635**. Source bytes scanned: **685451201**. New unique content blobs: **1048**, totaling **325500794** bytes. Recognized-secret sanitized files: **0**. See the explicit exclusions for credentials, local Clerk/session state, installed dependencies/PG binaries, live PostgreSQL data and runtime locks/caches. Those are intentionally not published. Source modules named `secrets.ts` are included and scanned.

To restore source/evidence, clone this backup branch and run `python3 restore.py --repo /path/to/clone --output /new/empty/output` from this directory. The restore tool validates hashes, writes only into a new empty output directory, never overwrites original paths and represents symlinks as target-text files unless later handled manually. Redactions cannot restore secret values.

This is a snapshot, not continuous backup. The separately committed `verification.json` records the final rescan and Git object checks; files created after its timestamp belong to later work.
