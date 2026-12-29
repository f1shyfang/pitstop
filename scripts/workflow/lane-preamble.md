Check the pinned toolchain first, before installation or edits. Read AGENTS.md,
docs/development.md (Local PR checks) and docs/issue-tracking.md. Verify Node
24.22.1 and pnpm 12.14.0 in the shell running CI, plus the documented tools
for your level. Read apps/web/AGENTS.md before web work. Report any missing
prerequisite as blocked. A failed install cannot be green.

Stay in the assigned worktree, branch and write boundary. Resume any partial
work carefully. Use only your reserved migration numbers and preserve applied
migrations. Dependencies control scheduling only. Do not merge other branches.
No live provider calls, spend, publishing, rollout changes or simulated live
success. No hosted workflow dispatch unless the lane explicitly authorizes it.

Iterate with `./tools/ci/pr.sh --fast`. Commit your changes. Before finishing,
run the supplied Final CI command on the clean commit. It reserves Docker capacity and
records HEAD and each summary. Fast and default lanes run the default PR suite.
Native lanes run default then native. All lanes configured with `all` run --all,
which includes both suites. Only push and open a PR after the command passes.
Use this command for Docker-backed checks so concurrent lanes respect the cap.
Never edit the evidence. If the commit changes, run it again. Report failures
and blockers honestly. Never weaken checks, skips or timeouts.

Push the exact tested commit to the assigned origin branch. Open or update its
PR against main. Paste every pr.sh summary table and full commit SHA into the PR
body. Use `Refs #N` only for issue references. No merging or auto-merge.
Return the PR URL, SHA, results and outstanding blockers.
