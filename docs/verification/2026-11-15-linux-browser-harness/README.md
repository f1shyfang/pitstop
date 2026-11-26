# Linux browser verification, 15 November 2026

Application source: `5d5a981b923693b57f48b3e073cac2fea23429a1`.
The changes in this PR affect verification helpers only.

Linux's `lsof` missed the listening Next process while `ss` returned its PID.
The recorded `ps lstart` value also drifted by three seconds for a live, unchanged
PID. Doctor now uses Linux socket-owner PIDs and a kernel boot/start-tick token,
then retains the exact process-group check. Other platforms keep their existing
commands. Producer setup uses the same Doctor process check.

The configured Clerk development instance rejects organization creation with
HTTP 403 and `organization_not_enabled_in_instance`. The helpers permit an absent
organization only for that exact response. They still create a disposable test
user, sign in through the real Clerk form and delete their exact owned fixtures.
Two initial authentication polls now allow 45 seconds for a cold Next render,
matching the existing Brand helper. Their assertions are unchanged.

## Executed verification

- Python listener/process tests: five passed.
- Node organization-boundary tests: two passed. Other API errors still propagate.
- Anonymous landing/auth navigation passed on an isolated app and native database.
- Real Clerk TEST browser run passed eight journeys: bootstrap, workspace
  create/rename/reload, both workspace-switch entries, Studio discovery,
  draft/Library persistence, audience/campaign creation, five-angle persistence
  and current Brand-reference submission.
- Review returned HTTP 422 because the empty baseline has no connected organic
  account. Approval was blocked; its dependent approved-brief assertion failed.
  These are retained failures, not accepted journeys. Publishing and Relay were
  excluded from this focused run. No model/storage/social provider call ran.
- Exact-owned Clerk cleanup and local instance cleanup passed. Evidence remains
  outside the deleted scratch checkout.

The [result record](result.json) contains the per-journey outcomes and two
screenshot hashes. Workspace and draft screenshots are included alongside it.
Earlier failed launches, the disabled-organization response and the five-second
poll failure remain under `/tmp/slowlane-evidence-20261115`; no secrets, cookies
or Clerk storage state are committed.

Independent GPT-6.1 Sol high review approved the listener, process-token,
organization and cleanup boundaries. Its producer-token compatibility finding
was fixed by using the existing shared Doctor before all fixture writes.
The populated-producer browser journey was not executed and is not certified.

## Reproduction

Install the pinned repository dependencies and configure Clerk TEST credentials
through the verification skill's allowlist. Set `VERIFY_NODE`, `VERIFY_PGBIN`,
`VERIFY_TOOLS_DIR` and `CHROMIUM_EXECUTABLE_PATH` for the host. Launch a new
evidence directory with `control.py launch`, run `landing.mjs` or
`VERIFY_FOCUS=studio,planning node authenticated.mjs`, then run `control.py cleanup`.
Use the full commands in `.cursor/skills/verify-slowlane/SKILL.md`; the original
checkout and its configured database must remain unused.

Refs #13. This evidence does not close integrated backend acceptance.
