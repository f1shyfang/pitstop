export async function verifyPerformanceConsent({
  page,
  expect,
  state,
  workspaceId,
  secondaryName,
  primaryName,
  api,
  action,
  saveRead,
  capture,
}) {
  const path = `/api/workspaces/${workspaceId}/performance/consent`;
  await page.goto(`${state.url}/analytics`);
  const section = page.locator("section").filter({
    has: page.getByRole("heading", {
      name: "Conversion attribution",
      exact: true,
    }),
  });
  await expect(section.getByText("Disabled", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  const initial = await api(path);
  expect(initial).toEqual({
    enabled: false,
    generation: "0",
    changedAt: null,
    purgeStatus: "none",
  });
  await page.reload();
  await expect(section.getByText("Disabled", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  expect(await api(path)).toEqual(initial);

  const response = page.waitForResponse(
    (r) => new URL(r.url()).pathname === path && r.request().method() === "PUT",
  );
  await action("Enable attribution through the explicit pilot grant", () =>
    section
      .getByRole("button", { name: "Enable attribution", exact: true })
      .click(),
  );
  const enabledResponse = await response;
  expect(enabledResponse.status()).toBe(200);
  expect(await enabledResponse.json()).toMatchObject({
    data: { enabled: true, generation: "1", purgeStatus: "none" },
  });
  await expect(section.getByText("Enabled", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  const enabled = await api(path);
  expect(enabled).toMatchObject({
    enabled: true,
    generation: "1",
    purgeStatus: "none",
  });
  await page.reload();
  await expect(section.getByText("Enabled", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  expect(await api(path)).toEqual(enabled);
  await capture("performance-consent-enabled-reloaded");

  const disableResponse = page.waitForResponse(
    (r) => new URL(r.url()).pathname === path && r.request().method() === "PUT",
  );
  await action("Disable attribution through the owner control", () =>
    section
      .getByRole("button", { name: "Disable attribution", exact: true })
      .click(),
  );
  expect((await disableResponse).status()).toBe(200);
  await expect(section.getByText("Disabled", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  const disabled = await api(path);
  expect(disabled).toMatchObject({
    enabled: false,
    generation: "2",
    purgeStatus: "pending",
  });
  await page.reload();
  await expect(section.getByText("Disabled", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  expect(await api(path)).toEqual(disabled);
  await expectPendingErasure();
  await capture("performance-consent-disabled-reloaded");
  await saveRead("performance-consent-pilot-lifecycle", {
    initial,
    enabled,
    disabled,
  });

  await page.locator(".workspace-select").click();
  await page.getByRole("button", { name: secondaryName, exact: true }).click();
  await expect(page.locator(".workspace-select")).toContainText(secondaryName);
  await expect(section.getByText("Disabled", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(section.getByRole("status")).toHaveCount(0);
  const workspaces = await api("/api/identity/workspaces");
  const secondary = workspaces.items.find((w) => w.name === secondaryName);
  expect(secondary?.id).toBeTruthy();
  const other = await api(
    `/api/workspaces/${secondary.id}/performance/consent`,
  );
  expect(other).toEqual(initial);
  await saveRead("performance-consent-workspace-isolation", {
    primaryWorkspaceId: workspaceId,
    secondaryWorkspaceId: secondary.id,
    primary: await api(path),
    secondary: other,
  });
  await page.locator(".workspace-select").click();
  await page.getByRole("button", { name: primaryName, exact: true }).click();
  await expect(page.locator(".workspace-select")).toContainText(primaryName);
  await page.reload();
  await expect(section.getByText("Disabled", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expectPendingErasure();
  expect(await api(path)).toEqual(disabled);

  async function expectPendingErasure() {
    await expect(section.getByRole("status")).toHaveText(
      "Linkage erasure is pending. Attribution cannot be re-enabled yet.",
    );
    await expect(
      section.getByRole("button", { name: "Enable attribution", exact: true }),
    ).toBeDisabled();
  }
}
