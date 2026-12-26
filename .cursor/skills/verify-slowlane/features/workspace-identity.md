# Workspace identity

A signed-in user creates and selects workspaces; owners can rename their workspace and see the persisted name after reloading.

## Sub-features

- `workspace-create`: create a workspace and become its owner.
- `workspace-select`: change the current workspace from the sidebar menu or Workspaces settings.
- `workspace-rename`: owner renames and reloads to confirm persistence.

## How to get to it (user POV)

- Open `/settings/workspaces`, including from the `Create a workspace` link on an empty Home.
- Click the sidebar's current workspace name, then `Manage workspaces`.
- Click another workspace in that sidebar menu or select it in the settings list.

## Driving it with Playwright

Preconditions: real designated Clerk test account signed in to this isolated instance. Run `"$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/authenticated.mjs "$RUN_DIR/run.json"` for the maintained executable version. Capture the signed-in account and selected workspace identity without recording credentials. Use unique names per run.

- **Create.** `await page.goto(baseURL + '/settings/workspaces')`; `await page.getByRole('button', {name:'New workspace', exact:true}).click()`; `await page.getByRole('textbox', {name:'Name', exact:true}).fill('Verification workspace')`; `await page.getByRole('button', {name:'Create workspace', exact:true}).click()`. Require the workspace in `Your workspaces` and selected in the sidebar, with Owner membership.
- **Rename.** `await page.getByRole('button', {name:'Rename', exact:true}).click()`; `await page.getByRole('textbox', {name:'Workspace name', exact:true}).fill('Verification renamed')`; `await page.getByRole('button', {name:'Save name', exact:true}).click()`; reload. Require the renamed value in workspace details and the sidebar. Bootstrap is a POST mutation that the app performs; do not call it as a read-only doctor probe. Corroborate through a read-only response from `/api/identity/workspaces` or this run's DB.
- **Menu entry.** `await page.getByRole('button', {name:'Verification renamed', exact:true}).click()`; `await page.getByRole('link', {name:'Manage workspaces', exact:true}).click()`; require `/settings/workspaces`.
- **Selection.** Create a second uniquely named workspace, then open its sidebar name button and click the first workspace name. Require the selected name and workspace-bound content to change. Repeat through settings: `await page.goto(baseURL + '/settings/workspaces')`; `await page.locator('.info-row').filter({has:page.getByText('Verification renamed', {exact:true})}).getByRole('button', {name:'Switch', exact:true}).click()` when that workspace is not current. Require its control to become `Current workspace`; capture the row's ARIA snapshot.
- **Proof.** Capture before/action/after and after reload. Retain successful creation/rename request status, returned workspace ID, and read-only persisted state. Disposable DB cleanup removes these local memberships/workspaces; no external Clerk account changes are part of this journey.

## Gotchas

- Empty data has no workspace. Doctor's public readiness does not imply membership readiness.
- A second workspace is required for selection coverage; report that entry as failed/blocked if it cannot be created.
- Rename requires owner access and loaded workspace detail/version. Don't click through a disabled control or inject membership.
- Do not use production account-security or invitation-delivery actions to prepare this local proof.

## Focused recovery

Run the authenticated helper with `VERIFY_FOCUS=settings,support,goal,rename` on a fresh default instance. The workspace chooser uses the row containing the selection button because the details panel repeats the current name. The goal check saves free text in Strategy, reloads it, verifies the persisted version and compares Home. The rename check opens a second tab in the same authenticated session, saves a competing name, requires explicit review of the retained draft and verifies the final name after reload. These checks do not cover separate sessions, goal presets or live providers.
