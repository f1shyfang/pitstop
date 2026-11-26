/** Read-only Pilot summary corroborated against the mounted UI; no grant/usage writes. */
export async function verifyPilotUsage({
  page,
  expect,
  state,
  workspaceId,
  primaryName,
  secondaryName,
  api,
  saveRead,
  capture,
}) {
  const endpoint = (id) => `/api/billing/workspaces/${id}/pilot`;
  const primary = await api(endpoint(workspaceId));
  expect(primary.state).toBe("active");
  expect(primary.meters["storage.bytes"].totals.state).toBe("verified");
  expect(BigInt(primary.meters["storage.bytes"].totals.used)).toBeGreaterThan(
    0n,
  );
  await page.locator(".account-menu").click();
  await page.getByRole("link", { name: "Pilot usage", exact: true }).click();
  await expect(page).toHaveURL(`${state.url}/settings/pilot`);
  const table = page.getByRole("table", {
    name: `Recorded allowance for ${primaryName}`,
  });
  await expect(table).toBeVisible();
  await expect(table).toHaveAttribute("data-policy-hash", primary.policyHash);
  await expect(table).toHaveAttribute(
    "data-policy-version",
    primary.policyVersion,
  );
  await expect(table.getByRole("row")).toHaveCount(11);
  const storage = table.getByRole("row", { name: /^Shared storage/ });
  expect(await storage.getByRole("cell").nth(1).textContent()).not.toBe(
    "0 bytes",
  );
  await capture("pilot-usage-primary");
  await page
    .getByRole("button", { name: "Refresh Pilot usage", exact: true })
    .click();
  await expect(table).toBeVisible();
  const primaryAfterRefresh = await api(endpoint(workspaceId));
  expect(primaryAfterRefresh).toEqual(primary);
  await page.locator(".workspace-select").click();
  await page.getByRole("button", { name: secondaryName, exact: true }).click();
  await expect(table).toHaveCount(0);
  const secondaryTable = page.getByRole("table", {
    name: `Recorded allowance for ${secondaryName}`,
  });
  await expect(secondaryTable).toBeVisible();
  const workspaces = await api("/api/identity/workspaces");
  const secondaryId = workspaces.items.find(
    (item) => item.name === secondaryName,
  )?.id;
  expect(secondaryId).toBeTruthy();
  const secondary = await api(endpoint(secondaryId));
  expect(secondary.state).toBe("active");
  expect(secondary.meters["storage.bytes"].totals).toMatchObject({
    state: "verified",
    used: "0",
    held: "0",
  });
  const secondaryStorage = secondaryTable.getByRole("row", {
    name: /^Shared storage/,
  });
  await expect(secondaryStorage.getByRole("cell").nth(1)).toHaveText("0 bytes");
  await page.reload();
  await expect(secondaryTable).toBeVisible();
  await expect(secondaryStorage.getByRole("cell").nth(1)).toHaveText("0 bytes");
  await capture("pilot-usage-secondary-reloaded");
  await page.locator(".workspace-select").click();
  await page.getByRole("button", { name: primaryName, exact: true }).click();
  await expect(table).toBeVisible();
  await page.reload();
  await expect(table).toBeVisible();
  await expect(page.locator(".account-menu")).toContainText(
    "Free Pilot · active",
  );
  await saveRead("pilot-usage-readonly-proof", {
    primary,
    primaryAfterRefresh,
    secondary,
    currentPrimaryAfterReload: await api(endpoint(workspaceId)),
    observed: {
      refresh: true,
      workspaceSwitchClearedOldTable: true,
      reloadPreservedScopedSummary: true,
      actualProducerStorageDistinctFromEmptyWorkspace: true,
      noPilotMutation: true,
    },
  });
}
