// Only used with a disposable owner and invitee. Every write comes from a UI
// control that was rendered while the acting user's membership allowed it.
export function workspaceAccess({
  expect,
  state,
  workspaceId,
  ownerPage,
  runId,
  capture,
  setupNetwork,
  evidence,
}) {
  const workspace = `/api/identity/workspaces/${workspaceId}`;
  const goal = `/api/planning/objective?workspaceId=${workspaceId}`;
  const name = `Shared workspace ${runId}`;
  const original = `Find early customers ${runId}`;
  const updated = `Reach local customers ${runId}`;
  const button = (page, name) =>
    page.getByRole("button", { name, exact: true });
  const field = (page, name) =>
    page.getByRole("textbox", { name, exact: true });
  const details = (page) =>
    page.getByRole("region", { name: "Workspace details" });
  const checks = [];
  evidence.workspaceAccess = { workspaceId, checks };
  async function tab(page) {
    const next = await page.context().newPage();
    await setupNetwork(next);
    return next;
  }
  async function read(page, path, status = 200) {
    const result = await page.evaluate(async (path) => {
      const response = await fetch(path, {
        cache: "no-store",
        redirect: "error",
      });
      return { status: response.status, body: await response.json() };
    }, path);
    expect(result.status).toBe(status);
    if (status === 404) {
      expect(result.body.error.code).toBe("NOT_FOUND");
      expect(result.body).not.toHaveProperty("data");
    }
    return result.body.data;
  }
  async function deniedReads(page, phase) {
    await read(page, workspace, 404);
    await read(page, goal, 404);
    checks.push({ phase, workspaceRead: 404, goalRead: 404 });
  }
  async function submit(page, label, path, status, phase, scope = page) {
    const method = path.endsWith("/transfer") ? "POST" : "PATCH";
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.request().method() === method &&
          r.url() === new URL(path, state.url).href,
      ),
      button(scope, label).click(),
    ]);
    const body = await response.json();
    checks.push({
      phase,
      method,
      status: response.status(),
      code: body.error?.code,
    });
    expect(response.status()).toBe(status);
    if (status === 403)
      expect(body.error).toMatchObject({
        code: "FORBIDDEN",
        message: "Workspace owner access required.",
      });
    if (status === 404) expect(body.error.code).toBe("NOT_FOUND");
    return body.data;
  }
  async function transfer(page, targetEmail, phase) {
    const [detail] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          response.url() === new URL(workspace, state.url).href,
      ),
      page.goto(`${state.url}/settings/members`),
    ]);
    expect(detail.status()).toBe(200);
    await detail.finished();
    const row = page
      .locator(".info-row")
      .filter({ hasText: targetEmail })
      .filter({
        has: button(page, "Transfer ownership"),
      });
    await button(row, "Transfer ownership").click();
    const dialog = page.getByRole("dialog", {
      name: "Manage workspace member",
    });
    await submit(
      page,
      "Transfer ownership",
      `${workspace}/transfer`,
      200,
      phase,
      dialog,
    );
    await expect(dialog).not.toBeVisible();
  }
  async function holdRename(page) {
    const pending = await tab(page);
    await pending.goto(`${state.url}/settings/workspaces`);
    await button(pending, "Rename").click();
    await field(pending, "Workspace name").fill(`Pending rename ${runId}`);
    await expect(button(pending, "Save name")).toBeEnabled();
    return pending;
  }
  async function saveGoal(page, text, version) {
    await button(page, "Change").click();
    await field(page, "Goal").fill(text);
    await submit(
      page,
      "Save goal",
      goal,
      200,
      version === 1 ? "owner goal" : "member goal",
    );
    await expect(page.locator(".goal-summary")).toContainText(text);
    await page.reload();
    await expect(page.locator(".goal-summary")).toContainText(text);
    const saved = await read(page, goal);
    expect(saved).toMatchObject({ text, version, workspace_id: workspaceId });
    return saved;
  }

  let memberGoal, memberRename, savedGoal, savedWorkspace;
  return {
    async prepare() {
      const before = await read(ownerPage, workspace);
      await ownerPage.goto(`${state.url}/settings/workspaces`);
      await button(ownerPage, "Rename").click();
      const input = field(ownerPage, "Workspace name");
      await input.fill("   ");
      await expect(details(ownerPage).getByRole("alert")).toContainText(
        "1–80 visible characters",
      );
      await expect(button(ownerPage, "Save name")).toBeDisabled();
      await capture("workspace-access-invalid-name", ownerPage);
      await input.fill(`Cancelled ${runId}`);
      await button(ownerPage, "Cancel").click();
      await ownerPage.reload();
      await expect(details(ownerPage)).toContainText(before.workspace.name);
      expect(await read(ownerPage, workspace)).toEqual(before);
      checks.push({
        phase: "owner validation and cancel",
        version: before.version,
      });
      await button(ownerPage, "Rename").click();
      await input.fill(name);
      await submit(ownerPage, "Save name", workspace, 200, "owner rename");
      await expect(ownerPage.locator(".workspace-select")).toContainText(name);
      await ownerPage.goto(`${state.url}/strategy`);
      await saveGoal(ownerPage, original, 1);
      await capture("workspace-access-owner-goal", ownerPage);
    },
    async beforeAcceptance(member) {
      await member.goto(`${state.url}/home`);
      await expect(
        member.getByRole("link", { name: "Create a workspace" }),
      ).toBeVisible();
      await deniedReads(member, "signed in before accepting");
    },
    async beforeRemoval(member, ownerEmail, memberEmail) {
      memberGoal = await tab(member);
      await memberGoal.goto(`${state.url}/settings/workspaces`);
      await expect(details(memberGoal)).toContainText(
        "Only the workspace owner can rename it.",
      );
      await expect(button(memberGoal, "Rename")).toHaveCount(0);
      await capture("workspace-access-member-role", memberGoal);
      const initial = await read(memberGoal, workspace);
      expect(initial.workspace).toMatchObject({
        id: workspaceId,
        name,
        role: "member",
      });
      await memberGoal.goto(`${state.url}/strategy`);
      await expect(memberGoal.locator(".goal-summary")).toContainText(original);
      await button(memberGoal, "0 audiences").click();
      const drawer = memberGoal.getByRole("dialog", { name: "Your audiences" });
      await expect(drawer).toContainText(
        "Ask the workspace owner to add an audience.",
      );
      await expect(button(drawer, "Add audience")).toHaveCount(0);
      await capture("workspace-access-member-audiences", memberGoal);
      await memberGoal.keyboard.press("Escape");
      await expect(drawer).toHaveCount(0);
      savedGoal = await saveGoal(memberGoal, updated, 2);
      await capture("workspace-access-member-goal", memberGoal);
      await ownerPage.goto(`${state.url}/home`);
      await expect(ownerPage.locator(".home-header")).toContainText(updated);
      expect(await read(ownerPage, goal)).toEqual(savedGoal);
      await capture("workspace-access-owner-home", ownerPage);

      // Transfer in another tab so a real, previously authorized form can
      // submit after a downgrade. The invitation delivery boundary is unchanged.
      const former = await holdRename(ownerPage);
      await transfer(ownerPage, memberEmail, "transfer to invitee");
      await submit(former, "Save name", workspace, 403, "demoted owner rename");
      await expect(details(former)).toContainText(
        "Only the workspace owner can rename it.",
      );
      await expect(field(former, "Workspace name")).toHaveCount(0);
      await capture("workspace-access-demoted", former);
      await former.close();
      memberRename = await holdRename(member);
      await transfer(memberGoal, ownerEmail, "restore original owner");
      savedWorkspace = await read(ownerPage, workspace);
      expect(savedWorkspace).toMatchObject({
        workspace: { id: workspaceId, name, role: "owner" },
        version: initial.version + 2,
      });
      await memberGoal.goto(`${state.url}/strategy`);
      await button(memberGoal, "Change").click();
      await expect(field(memberGoal, "Goal")).toHaveValue(updated);
      await field(memberGoal, "Goal").fill(`Pending goal ${runId}`);
      await capture("workspace-access-before-revoke", memberGoal);
    },
    async afterRemoval() {
      await submit(memberGoal, "Save goal", goal, 404, "revoked member goal");
      await submit(
        memberRename,
        "Save name",
        workspace,
        404,
        "revoked member rename",
      );
      await expect(
        memberGoal.getByRole("heading", { name: "Choose a workspace" }),
      ).toBeVisible();
      await expect(
        memberRename.getByText("No workspaces", { exact: true }),
      ).toBeVisible();
      await expect(field(memberGoal, "Goal")).toHaveCount(0);
      await expect(field(memberRename, "Workspace name")).toHaveCount(0);
      await deniedReads(memberGoal, "after removal");
      await capture("workspace-access-revoked-goal", memberGoal);
      await capture("workspace-access-revoked-name", memberRename);
      await ownerPage.goto(`${state.url}/strategy`);
      await expect(ownerPage.locator(".goal-summary")).toContainText(updated);
      await expect(ownerPage.locator(".workspace-select")).toContainText(name);
      expect(await read(ownerPage, goal)).toEqual(savedGoal);
      expect(await read(ownerPage, workspace)).toEqual(savedWorkspace);
      checks.push({
        phase: "unchanged after removal",
        goalVersion: savedGoal.version,
        workspaceVersion: savedWorkspace.version,
      });
      await capture("workspace-access-owner-final", ownerPage);
    },
  };
}
