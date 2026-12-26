import { readFile } from "node:fs/promises";
import { join } from "node:path";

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

  if (state.performance_jobs) {
    // Invoke the isolated worker from Node. Browser contexts never receive the
    // service token. Do not follow redirects or save request headers.
    if (
      state.url !== `http://127.0.0.1:${state.port}` ||
      !Number.isInteger(state.port)
    )
      throw Error("Expected the isolated loopback Performance worker");
    const endpoint = new URL("/api/performance/jobs", state.url);
    const token = await readFile(
      join(state.scratch, "performance-job-token"),
      "utf8",
    );
    const run = (authorized) =>
      fetch(endpoint, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          ...(authorized ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ limit: 1 }),
        signal: AbortSignal.timeout(90_000),
      });
    const denied = await run(false);
    expect(denied.status).toBe(401);
    expect(await api(path)).toEqual(disabled);
    const result = await run(true);
    expect(result.status).toBe(200);
    const { data } = await result.json();
    await saveRead("performance-worker-outcomes", {
      denied: denied.status,
      outcomes: data.outcomes,
    });
    expect(data.outcomes).toContainEqual({
      runId: `consent:${workspaceId}:2:erase_linkage`,
      status: "done",
    });
    for (const id of [workspaceId, secondary.id])
      expect(data.outcomes).toContainEqual({
        runId: `retention:${id}`,
        status: "done",
      });
    for (const outcome of data.outcomes) expect(outcome.status).toBe("done");

    // The worker completing cannot silently re-enable attribution.
    const complete = { ...disabled, purgeStatus: "complete" };
    expect(await api(path)).toEqual(complete);
    await action("Refresh consent after the isolated erasure job", () =>
      section
        .getByRole("button", { name: "Refresh consent status", exact: true })
        .click(),
    );
    await expect(section.getByRole("status")).toHaveText(
      "Linkage erasure is complete.",
    );
    const enable = section.getByRole("button", {
      name: "Enable attribution",
      exact: true,
    });
    await expect(enable).toBeEnabled();
    await capture("performance-consent-erased");
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === path && r.request().method() === "PUT",
      ),
      action("Explicitly re-enable attribution after erasure", () =>
        enable.click(),
      ),
    ]);
    expect(response.status()).toBe(200);
    const reenabled = await api(path);
    expect(reenabled).toMatchObject({
      enabled: true,
      generation: "3",
      purgeStatus: "complete",
    });
    await page.reload();
    await expect(section.getByText("Enabled", { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    expect(await api(path)).toEqual(reenabled);
    const untouched = await api(
      `/api/workspaces/${secondary.id}/performance/consent`,
    );
    expect(untouched).toEqual(initial);
    await saveRead("performance-consent-erasure", {
      complete,
      reenabled,
      untouched,
    });
    await capture("performance-consent-reenabled-reloaded");
  }

  async function expectPendingErasure() {
    await expect(section.getByRole("status")).toHaveText(
      "Linkage erasure is pending. Attribution cannot be re-enabled yet.",
    );
    await expect(
      section.getByRole("button", { name: "Enable attribution", exact: true }),
    ).toBeDisabled();
  }
}
