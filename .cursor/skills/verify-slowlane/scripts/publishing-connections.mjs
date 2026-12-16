export async function verifyPublishingConnections({
  page,
  expect,
  state,
  workspaceId,
  primaryName,
  secondaryName,
  api,
  action,
  saveRead,
  capture,
}) {
  const path = `/api/publishing/workspaces/${workspaceId}/connection-capacity`;
  const empty = { state: "verified", used: "0", held: "0" };
  const text =
    "Pilot connections: 0 connected, 0 awaiting completion, out of five slots.";
  await page.goto(`${state.url}/settings/integrations`);
  await expect(page.getByText(text, { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  const initial = await api(path);
  expect(initial).toMatchObject(empty);
  expect(
    await api(`/api/publishing/workspaces/${workspaceId}/connection-flows`),
  ).toEqual({ items: [], nextCursor: null });
  await page.reload();
  await expect(page.getByText(text, { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  expect(await api(path)).toEqual(initial);
  await capture("publishing-connections-empty-reloaded");
  const youtube = page
    .locator(".info-row")
    .filter({ has: page.getByText("YouTube", { exact: true }) });
  const response = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname ===
        `/api/publishing/workspaces/${workspaceId}/connections/youtube` &&
      r.request().method() === "POST",
  );
  await action(
    "Attempt YouTube connection without administrator provider credentials",
    () => youtube.getByRole("button", { name: "Connect", exact: true }).click(),
  );
  const blocked = await response;
  expect(blocked.status()).toBe(503);
  await expect(
    page.getByText(
      "youtube connection is not available. Check provider setup and workspace access.",
      { exact: true },
    ),
  ).toBeVisible();
  expect(new URL(page.url()).origin).toBe(state.url);
  expect(await api(path)).toEqual(initial);
  expect(
    await api(`/api/publishing/workspaces/${workspaceId}/connection-flows`),
  ).toEqual({ items: [], nextCursor: null });
  await page.goto(`${state.url}/settings/account-setup`);
  await expect(
    page.getByRole("heading", {
      name: "Connect accounts you already own",
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByText(text, { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await page.locator(".workspace-select").click();
  await page.getByRole("button", { name: secondaryName, exact: true }).click();
  await expect(page.locator(".workspace-select")).toContainText(secondaryName);
  await expect(page.getByText(text, { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  const workspaces = await api("/api/identity/workspaces");
  const secondary = workspaces.items.find((w) => w.name === secondaryName);
  expect(secondary?.id).toBeTruthy();
  const other = await api(
    `/api/publishing/workspaces/${secondary.id}/connection-capacity`,
  );
  expect(other).toMatchObject(empty);
  await page.locator(".workspace-select").click();
  await page.getByRole("button", { name: primaryName, exact: true }).click();
  await expect(page.locator(".workspace-select")).toContainText(primaryName);
  await page.reload();
  await expect(page.getByText(text, { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  expect(await api(path)).toEqual(initial);
  await saveRead("publishing-connections-pilot-browser", {
    workspaceId,
    secondaryWorkspaceId: secondary.id,
    initial,
    secondary: other,
    missingProviderStatus: blocked.status(),
    boundary:
      "Real Clerk/UI/pilot admission; provider unavailable before OAuth allocation. No OAuth provider acceptance or publication proved.",
  });
}

export async function verifyServiceHttpAuthentication({
  expect,
  state,
  saveRead,
}) {
  const workspace = "10000000-0000-4000-8000-000000000001";
  const paths = [
    "/api/internal/jobs/publishing/oauth-expiry",
    "/api/internal/jobs/publishing/run",
    "/api/performance/jobs",
    `/api/workspaces/${workspace}/performance/touchpoints/import`,
    `/api/workspaces/${workspace}/performance/conversions/import`,
    `/api/workspaces/${workspace}/performance/conversions/adjustments/import`,
  ];
  const observations = [];
  for (const pathname of paths) {
    const response = await fetch(`${state.url}${pathname}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(45_000),
    });
    expect(response.status, pathname).toBe(401);
    expect(response.headers.get("content-type"), pathname).toContain(
      "application/json",
    );
    const body = await response.json();
    expect(body.error).toMatchObject({
      code: "UNAUTHENTICATED",
      message: "Service authentication required.",
    });
    observations.push({
      pathname,
      status: response.status,
      error: body.error.code,
      message: body.error.message,
    });
  }
  const protectedPath = `/api/workspaces/${workspace}/performance/consent`;
  const response = await fetch(`${state.url}${protectedPath}`);
  const body = await response.json();
  expect(response.status).toBe(401);
  expect(body.error.message).toBe("Sign in to continue.");
  observations.push({
    pathname: protectedPath,
    status: response.status,
    error: body.error.code,
    message: body.error.message,
  });
  for (const method of ["GET", "HEAD"]) {
    const pathname = "/api/creative/provider-media";
    const media = await fetch(`${state.url}${pathname}`, {
      method,
      signal: AbortSignal.timeout(45_000),
    });
    expect(media.status, `${method} ${pathname}`).toBe(401);
    expect(media.headers.get("cache-control")).toContain("no-store");
    expect(await media.text()).toBe("");
    observations.push({
      pathname,
      method,
      status: media.status,
      boundary: "Bodyless capability rejection without a Clerk session",
    });
  }
  for (const [method, pathname] of [
    ["POST", "/api/creative/provider-media"],
    ["GET", "/api/creative/provider-media-extra"],
  ]) {
    const protectedMedia = await fetch(`${state.url}${pathname}`, {
      method,
      signal: AbortSignal.timeout(45_000),
    });
    expect(protectedMedia.status, `${method} ${pathname}`).toBe(401);
    const failure = await protectedMedia.json();
    expect(failure.error.message).toBe("Sign in to continue.");
    observations.push({
      pathname,
      method,
      status: protectedMedia.status,
      error: failure.error.code,
      message: failure.error.message,
    });
  }
  await saveRead("service-http-auth-boundaries", {
    observations,
    boundary:
      "Cookie-free HTTP requests reach service bearer authentication; no service job was authorized or executed. Exact media GET/HEAD reach capability rejection without Clerk; other methods and lookalike paths remain Clerk protected. No media capability or content fetch is proved. Interactive consent remains Clerk protected.",
  });
}
