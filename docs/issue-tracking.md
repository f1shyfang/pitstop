# GitHub Issues and Projects

[Issues](https://github.com/f1shyfang/pitstop/issues) track work;
[Fastlane delivery](https://github.com/users/f1shyfang/projects/2) tracks its status.
The project is private and linked to this repository.

## Intake and triage

Use the bug, feature, or implementation task form. Each applies `needs-triage`.
The domain dropdown records scope in the issue body; triage adds the matching
`domain:*` label. Apply one priority label (`priority:high` or `priority:normal`)
and set the project's Priority field when scheduling.

Triage uses one of `needs-triage`, `needs-info`, `ready-for-agent`,
`ready-for-human`, or `wontfix`. Remove the previous triage label when advancing.
Add `blocked` only with a named dependency and a clear unblock condition.
Existing GitHub type labels (`bug`, `enhancement`, `documentation`) remain available.

## Delivery

- **Todo**: accepted backlog or acceptance still pending.
- **In Progress**: someone is actively implementing or verifying the issue.
- **Done**: acceptance criteria met with linked review and verification evidence.

Track backend acceptance in [#1](https://github.com/f1shyfang/pitstop/issues/1) and product work in [#15](https://github.com/f1shyfang/pitstop/issues/15).
Issues #2–#13 and #16–#22 closed during consolidation. Use their plans and evidence when checking the acceptance criteria in the open epics.

The integrated backend program, shared contracts and verification records live
on `main` under `docs/slowlane/`. Completed planning packages live under
`docs/slowlane/feature-planning/`; their document reviews do not establish runtime
acceptance. Consult the current recovery program and existing owners before
starting work. Unfinished source checkpoints remain on separate branches. The
project is not a live monitor of agent activity.

PRs use `Refs #N` for partial work and `Closes #N` only for full acceptance.
New Git branches use the `MichaelF/` prefix. Close an issue only after review and
meaningful verification; document missing provider credentials or live proof.

## Project membership and synchronization

The forms request project membership for reporters with project write access.
GitHub does not add issues for reporters without that access via the form field.
Issues opened through the API/CLI also need adding explicitly. The project has
no repository automation token or secret dependency.

After creating issues outside the forms, or to reconcile closed/reopened issues:

```sh
gh auth status
python3 scripts/sync-github-project.py
```

This requires repository access and the GitHub CLI `project` scope. The script
adds repository issues, maps closed issues to Done, returns reopened Done issues
to Todo, and preserves other manually selected open statuses. It does not edit
issue bodies, labels, assignees, or acceptance decisions. Run it after closure if
GitHub's built-in status workflows are not enabled. It fails visibly on API errors.

Maintainers can enable the project's built-in auto-add workflow with
`repo:f1shyfang/pitstop is:issue is:open` for future intake without a token.
No scheduled or event-based synchronization is installed by this setup.

GitHub references: [issue form syntax](https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/syntax-for-issue-forms),
[project auto-add](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/adding-items-automatically).
