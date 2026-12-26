export async function signInFixture({
  page,
  setupClerkTestingToken,
  state,
  email,
  password,
  organization,
  expect,
}) {
  await setupClerkTestingToken({ page });
  await page.goto(`${state.url}/sign-in`);
  await page.getByRole("textbox", { name: /email address/i }).fill(email);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("textbox", { name: /password/i }).fill(password);
  await page.getByRole("button", { name: /^(Continue|Sign in)$/i }).click();
  const otp = page.getByRole("textbox", {
    name: "Enter verification code",
    exact: true,
  });
  await expect
    .poll(
      async () =>
        !new URL(page.url()).pathname.startsWith("/sign-in") ||
        (await otp.isVisible()) ||
        (organization &&
          (await page
            .getByText(organization.name, { exact: true })
            .isVisible())),
      { timeout: 45_000 },
    )
    .toBeTruthy();
  if (await otp.isVisible()) {
    await page.waitForFunction(() => {
      const v = globalThis.Clerk?.client?.signIn?.secondFactorVerification;
      return (
        v?.strategy === "email_code" &&
        v.status === "unverified" &&
        v.error === null
      );
    });
    await otp.fill("424242");
  }
  await expect
    .poll(
      async () =>
        !new URL(page.url()).pathname.startsWith("/sign-in") ||
        (organization &&
          (await page
            .getByText(organization.name, { exact: true })
            .isVisible())),
      { timeout: 45_000 },
    )
    .toBeTruthy();
  if (organization && new URL(page.url()).pathname.startsWith("/sign-in"))
    await page.getByText(organization.name, { exact: true }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/sign-in"));
}

export async function verifySecondSession({
  page,
  other,
  state,
  renamed,
  userId,
  expect,
}) {
  await other.goto(`${state.url}/settings/workspaces`);
  await expect(other.locator(".workspace-select")).toContainText(renamed);
  // Compare in memory only. Session and account IDs do not belong in evidence.
  const read = (target) =>
    target.evaluate(() => ({
      session: globalThis.Clerk?.session?.id,
      user: globalThis.Clerk?.user?.id,
    }));
  const [first, second] = await Promise.all([read(page), read(other)]);
  if (
    !first.session ||
    !second.session ||
    first.session === second.session ||
    first.user !== userId ||
    second.user !== userId
  )
    throw Error(
      "Expected distinct Clerk sessions for the same disposable user",
    );
}

export async function verifyGoalReadback({
  page,
  secondPage,
  state,
  expect,
  api,
  capture,
  saveRead,
  workspaceId,
  renamed,
  goal,
  kind,
}) {
  await expect(
    page.getByRole("textbox", { name: "Goal", exact: true }),
  ).not.toBeVisible();
  await expect(page.locator(".goal-summary")).toContainText(goal);
  await page.reload();
  await expect(page.locator(".goal-summary")).toContainText(goal);
  const saved = await api("/api/planning/objective");
  expect(saved.text).toBe(goal);
  expect(saved.version).toBeGreaterThan(0);
  await saveRead(`${kind}-persisted`, { workspaceId, version: saved.version });
  await capture(`${kind}-after-reload`);
  await page.goto(`${state.url}/home`);
  await expect(page.locator(".home-header")).toContainText(goal);

  if (!secondPage) throw Error("Second session sign-in failed");
  await secondPage.goto(`${state.url}/strategy`);
  await expect(secondPage.locator(".workspace-select")).toContainText(renamed);
  await expect(secondPage.locator(".goal-summary")).toContainText(goal);
  await secondPage.getByRole("button", { name: "Change", exact: true }).click();
  await expect(
    secondPage.getByRole("textbox", { name: "Goal", exact: true }),
  ).toHaveValue(goal);
  const read = await api("/api/planning/objective", secondPage);
  expect(read.text).toBe(goal);
  expect(read.version).toBe(saved.version);
  await saveRead(`${kind}-second-session`, {
    workspaceId,
    version: read.version,
  });
  await capture(`${kind}-second-session-editor`, secondPage);
  await secondPage.goto(`${state.url}/home`);
  await expect(secondPage.locator(".home-header")).toContainText(goal);
  await capture(`${kind}-second-session-home`, secondPage);
  return saved.version;
}
