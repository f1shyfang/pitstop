# Project pstack skills

The repository contains 60 active Codex-adapted pstack skills in `.agents/skills`: the 58 installed bundle skills listed in `.agents/pstack/skills.json`, plus `pstack-codex` and `pstack-automations`. These were imported from the active `~/.codex/skills` installation on 5 November 2026. Archived skills and backup runtime defaults were not imported. The upstream MIT license is retained at [`.agents/pstack/LICENSE`](../.agents/pstack/LICENSE).

The existing verification skill is exposed as a relative directory symlink:

```text
.agents/skills/verify-slowlane -> ../../.cursor/skills/verify-slowlane
```

Both entry points use the same unchanged `SKILL.md`, scripts, feature index and feature recipes. Keep that canonical directory in place: helpers calculate the repository root from their location, and the authenticated harness calls the canonical lifecycle/producer helpers. There is no duplicated verification implementation to synchronize. Integration onto current `main` preserves its newer Brand helper and recipe; the validator counts resources dynamically.

Codex scans repository `.agents/skills` folders and supports symlinked skill directories. Its selector can show same-name user and repository skills separately; use the repository path when ambiguous. See [official skill discovery documentation](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills). The imported `agents/openai.yaml` policies are preserved: **57 skills remain explicit-only**. Select them with `$skill-name`; making them implicit is a user preference left unchanged. If a current chat does not refresh its catalog, restart it.

## Supporting resources and routing

Shared adapted docs, fallback agent briefs, a dormant Benny automation pack and the existing 21-role model configuration are vendored under `.agents/pstack/`. Full skill resources include scripts, lockfiles, templates, playbooks and test fixtures; installed `node_modules`, Python caches and backups are excluded. No resource depends on a home-directory symlink. The manifest records packaged hashes and executable flags. Concrete Markdown links resolve within the repository.

Installed absolute adapter, skill and routing references were translated to repository paths. Read [the adapter](../.agents/skills/pstack-codex/SKILL.md) before a pstack workflow. `.agents/` command paths are relative to the repository root; Markdown links are relative to their containing file. `route.py` locates its routing JSON relative to itself, including when invoked from another directory or a relocated checkout. Existing role models, budgets and panel sizes were preserved. The saved availability date remains historical; only the live spawn schema establishes availability. No custom agent types or user-level Codex settings were installed or changed.

## Validate or repeat setup

An ordinary clone already contains the skills and needs no importer run. Validate without the original installation or live services:

```sh
python3 scripts/validate-pstack-skills.py
```

Set `VERIFY_NODE` to a suitable Node binary if needed. This check validates packaged hashes/modes, discovery metadata, resource links, the verification alias, helper syntax, lifecycle help and routing against its saved model snapshot. It does not drive the app or prove current model entitlement.

To compare or recreate missing package files from the same active installation:

```sh
python3 scripts/sync-pstack-skills.py
python3 scripts/sync-pstack-skills.py --apply
```

The first command checks without writing. The second creates only missing files and the relative verification link. Identical files are skipped. A content/mode conflict or destination symlink is reported before any write; no files are deleted. Destination-only files and the canonical verification skill are preserved. Source upgrades and intentional repository edits require manual conflict review rather than an overwrite flag. Source directories and the license can be supplied through `--skills-source`, `--runtime-source` and `--license-source`; see `--help`. The importer is for the adapted installation, not unadapted upstream skills. After a deliberate package update, review and regenerate its manifest through the import workflow.

The existing actor-provisioning fixture's tracked-repository hash helper now hashes symlink target text rather than dereferencing links. CI exposed its former file-only assumption (`EISDIR` on the verification directory link). Regular tracked files retain their existing hash behavior; tracked files beneath the canonical verification directory remain independently covered.

## Machine dependencies and open choices

- The verification skill retains its existing `/opt/homebrew/opt/postgresql@17/bin` default and example `/Users/mf/...` Node, Playwright and Chromium paths. Use `VERIFY_NODE`, `VERIFY_PGBIN`, `PLAYWRIGHT_MODULE`, `CHROMIUM_EXECUTABLE_PATH` and `VERIFY_TOOLS_DIR` as documented there. Node 24.22.1, pnpm 12.14.0, PostgreSQL 17 with vector, installed workspace dependencies, `ps`/`lsof` and Chromium are verification prerequisites. The default shell Node on this machine is 22.23.2, so the live check used the documented bundled Node 24 binary.
- On this machine `~/Library/Caches/ms-playwright` and `~/.cache/uv` point to an unavailable `/Volumes/Backup/leibniz-local-verification/caches/` location. The documented Chromium-1248 example is unavailable. The live check used `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` through the existing override; the metadata validator used an isolated `/tmp` uv cache. Those fallbacks do not repair the default cache links.
- Authenticated journeys require development Clerk configuration and create/delete owned test fixtures. They were not run for this setup. Live Relay still requires explicit authorization to reuse the existing OpenAI key and `VERIFY_LIVE_RELAY=1`. Synthetic producer setup remains a separate opt-in and needs ffmpeg/libx264. No model/provider key, external account, storage credential or production DB was added to this package.
- Poteto helper CLIs require Bun and their own package dependencies; their frozen-lockfile bootstrap remains intact. Statechart requires a supported Node or Bun, TLC and Java (via mise or `TLA2TOOLS`/`JAVA`), with separate Pele rendering setup. Package validation is not execution proof for those workflows.
- Cursor transcript paths and the Cursor-history lookup in `poteto-mode/scripts/worktree-audit.sh` remain upstream-specific. That audit can also fetch refs. Use Codex chat tools for Codex history; do not treat this audit as a read-only history proof. An archive-origin path in Benny's `FOR_AGENTS.md` is historical provenance, not a runtime dependency.
- Cursor-only `Task`, `AskQuestion`, `TodoWrite`, `/loop`, Bugbot, generic webhook and deslop capabilities are governed by the adapter's live-tool mappings and disclosed fallbacks. Origin CLI, browser/video recording and external trackers require their actual runtime tools. Missing capability must be reported by the invoked workflow.
- Slack is not connected in this session. Benny is supporting material, with no source channel, identity, tracker, cadence or write permissions selected. No automation is registered or enabled. Activation choices, invocation-policy changes and model/budget changes remain open for the user.

## Verification performed on 5 November 2026

- Codex CLI's native `skills/list` returned **61 enabled repository skills, no discovery errors**, for both the repository root and `apps/web`, including the symlinked verification skill. The debug prompt listed the four implicit skills; explicit-only skills were verified in the full selector inventory.
- The bundled skill-creator validator passed all 61 entry points using an isolated PyYAML environment. Repository validation passed **631 packaged files, 219 concrete resource links, 122 relative code imports, all five verification helper syntax checks**, lifecycle help and routing. Git ignore checks found no ignored packaged resources. All 21 configured roles also validated against a JSON copy of this session's actual spawn model/effort schema; no delegates were spawned.
- Repeating the importer produced zero new files. A separate temporary destination proved byte-stable repeat execution, refusal to overwrite an edited skill, preservation of an unrelated file and routing resolution after relocation, invoked from `/tmp`.
- Through `.agents/skills/verify-slowlane`, the unchanged lifecycle helper launched an isolated app with Node 24.22.1, **10 applied journaled migrations and zero workspaces**, and passed Doctor. The first landing attempt failed because the default Playwright browser was unavailable; Doctor passed again and the retry with installed Chrome passed all four CTA auth forms and the anonymous protected-Home redirect.
- Cleanup completed, removed the owned disposable checkout/DB cluster and retained **21 evidence files** at `/tmp/slowlane-pstack-verification-20261105/`. `result.json`, `doctor.json`, screenshots, snapshots and logs remain there until temporary-file cleanup. The source revision was `ec044ef7cd30e592d7871940cce97cdf8ba508af`; the launcher copied current tracked contents, including pre-existing local edits, so this is development-run evidence rather than a clean-commit or deployment proof.

No authenticated workspace journeys, producer fixtures, live Relay calls, worker execution, social publication, production builds or deployment checks ran. The original verification tree has no changes. Existing unrelated work was left in place. No branch, commit, push, schedule or external tracker write was created.
