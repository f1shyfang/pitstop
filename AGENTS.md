# Repository instructions

- Name every new Git branch `MichaelF/<name>`; interpret a requested `/MichaelF` prefix as `MichaelF/`.
- Project skills are in `.agents/skills/`. Before using pstack, read [.agents/skills/pstack-codex/SKILL.md](.agents/skills/pstack-codex/SKILL.md); its Codex mappings supersede upstream Cursor harness instructions. Load only skills relevant to the current task.
- For Slowlane browser verification, read [.agents/skills/verify-slowlane/SKILL.md](.agents/skills/verify-slowlane/SKILL.md) and its feature map. This resolves to the existing `.cursor/skills/verify-slowlane` tree. Preserve its isolation, provider opt-ins, evidence and cleanup behavior.
- See [docs/pstack-skills.md](docs/pstack-skills.md) for package validation, runtime dependencies and unresolved capability choices. Installation alone grants no external write or recurring-work authorization.
- Follow [docs/issue-tracking.md](docs/issue-tracking.md) for work tracking and [docs/development.md](docs/development.md) for app setup. Read `apps/web/AGENTS.md` before work in the web app.

## Pull request verification

- Run `./tools/ci/pr.sh --fast` during development and `./tools/ci/pr.sh` before opening a PR. Use `--native` for database and integration work and `--all` for high-risk or CI changes. See [local CI](docs/development.md#local-pr-checks) for prerequisites and coverage.
- Report failed or blocked checks and rerun them with `./tools/ci/pr.sh --only CHECK`. GitHub Actions run only when dispatched manually, so the local runner is the merge gate; record its output in the PR. Keep test commands in `tools/ci/` shared with Actions. Keep live provider acceptance and releases separate from local checks.
