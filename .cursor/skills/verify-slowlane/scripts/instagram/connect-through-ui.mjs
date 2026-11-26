import assert from "node:assert/strict";
import { fixtureMeta } from "./controlled-meta.mjs";

/** Controlled verification helper. Real UI mutations; only the external provider consent
 * redirect and server Meta HTTP are controlled. Requires launcher attestation. */
export async function connectInstagramThroughUI({
  page,
  expect,
  state,
  workspaceId,
  action,
  capture,
  saveRead,
}) {
  assert(state.producer_fixtures === true && !state.cleaned);
  assert(
    state.controlled_meta_transport?.enabled === true &&
      state.controlled_meta_transport.forbids_publication === true,
  );
  assert(state.publishing_factory_scope?.worker_started === false);
  const origin = new URL(state.url);
  assert(
    origin.protocol === "http:" &&
      origin.hostname === "localhost" &&
      Number(origin.port) === state.port,
  );
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
  assert(uuid.test(workspaceId));
  const path = `/api/publishing/workspaces/${workspaceId}`;
  let consentRedirects = 0;
  let consentError = null;
  let startResultPromise;
  const providerRedirect = async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    try {
      assert(request.isNavigationRequest() && request.method() === "GET");
      assert.equal(url.origin, "https://www.facebook.com");
      assert.equal(url.pathname, `/${fixtureMeta.version}/dialog/oauth`);
      assert.equal(url.searchParams.get("client_id"), fixtureMeta.appId);
      assert.equal(
        url.searchParams.get("redirect_uri"),
        origin.origin + "/api/publishing/connections/instagram/callback",
      );
      assert.deepEqual(
        (url.searchParams.get("scope") ?? "").split(/[\s,]+/).sort(),
        [
          "instagram_basic",
          "instagram_content_publish",
          "pages_read_engagement",
          "pages_show_list",
        ].sort(),
      );
      const signedState = url.searchParams.get("state");
      assert(signedState && consentRedirects === 0);
      // Observe status only. Navigation can discard the start response body;
      // the real UI's later candidate GET supplies the actual flow identity.
      const observedStart = await startResultPromise;
      if (observedStart.failure) throw observedStart.failure;
      assert.equal(observedStart.status, 200);
      consentRedirects++;
      const callback = new URL(
        "/api/publishing/connections/instagram/callback",
        origin,
      );
      callback.searchParams.set("state", signedState);
      callback.searchParams.set("code", fixtureMeta.code);
      await route.fulfill({
        status: 303,
        headers: { location: callback.href, "cache-control": "no-store" },
        body: "",
      });
    } catch (error) {
      consentError = error;
      await route.abort("blockedbyclient").catch(() => {});
    }
  };
  // All browser Meta origins are intercepted, including undeclared subdomains.
  const metaPattern =
    /^https?:\/\/(?:[^/]+\.)?(?:facebook|instagram)\.com(?::\d+)?\//i;
  await page.route(metaPattern, providerRedirect);
  try {
    const capacity = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === path + "/connection-capacity" &&
        r.request().method() === "GET",
    );
    await page.goto(origin.origin + "/settings/integrations");
    const initial = await (await capacity).json();
    assert(initial?.data);
    if (initial.data.state !== "verified") {
      await page
        .getByRole("checkbox", {
          name: "Review current accounts and unfinished authorizations while preserving existing usage.",
        })
        .check();
      await action("Review actual existing connection capacity", () =>
        page
          .getByRole("button", {
            name: "Review connection capacity",
            exact: true,
          })
          .click(),
      );
    }
    await expect(
      page.getByText(/Pilot connections: .* out of five slots\./),
    ).toBeVisible({ timeout: 30_000 });
    const instagram = page
      .locator(".info-row")
      .filter({ has: page.getByText("Instagram", { exact: true }) });
    startResultPromise = page
      .waitForResponse(
        (r) =>
          new URL(r.url()).pathname === path + "/connections/instagram" &&
          r.request().method() === "POST",
      )
      .then(async (response) => {
        const status = response.status();
        await saveRead("instagram-owner-start-result", {
          status,
        });
        return { status };
      })
      .catch((failure) => ({ failure }));
    const candidatesResultPromise = page
      .waitForResponse((response) => {
        const pathname = new URL(response.url()).pathname;
        const prefix = `/api/publishing/oauth/${workspaceId}/`;
        return (
          response.request().method() === "GET" &&
          pathname.startsWith(prefix) &&
          uuid.test(pathname.slice(prefix.length))
        );
      })
      .then(async (response) => {
        const body = await response.json();
        const observedFlowId = new URL(response.url()).pathname
          .split("/")
          .at(-1);
        await saveRead("instagram-owner-candidates-result", {
          status: response.status(),
          observedFlowId,
          flowId: body?.data?.flowId ?? null,
          revision: body?.data?.revision ?? null,
          candidateCount: body?.data?.candidates?.length ?? null,
          error: body?.error ?? null,
        });
        return { status: response.status(), body, observedFlowId };
      })
      .catch((failure) => ({ failure }));
    await action("Start Instagram connection through the owner UI", () =>
      instagram.getByRole("button", { name: "Connect", exact: true }).click(),
    );
    const startResult = await startResultPromise;
    if (startResult.failure) throw startResult.failure;
    assert.equal(
      startResult.status,
      200,
      "Owner UI connection start failed; inspect instagram-owner-start-result.json.",
    );
    const choices = page.getByRole("region", { name: "Choose social account" });
    try {
      await expect(choices).toBeVisible({ timeout: 30_000 });
    } catch (error) {
      throw consentError ?? error;
    }
    const candidatesResult = await candidatesResultPromise;
    if (candidatesResult.failure) throw candidatesResult.failure;
    assert.equal(candidatesResult.status, 200);
    const flowId = candidatesResult.body?.data?.flowId;
    assert(uuid.test(flowId));
    assert.equal(flowId, candidatesResult.observedFlowId);
    await expect(choices.locator("input[type=radio]")).toHaveCount(1);
    await choices.locator("input[type=radio]").check();
    const selection = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname ===
          `/api/publishing/oauth/${workspaceId}/${flowId}/select` &&
        r.request().method() === "POST",
    );
    await action(
      "Select the actual controlled Instagram professional account",
      () =>
        choices
          .getByRole("button", {
            name: "Connect selected account",
            exact: true,
          })
          .click(),
    );
    const selectionResponse = await selection;
    const selected = await selectionResponse.json();
    await saveRead("instagram-owner-select-result", {
      status: selectionResponse.status(),
      accountId: selected?.data?.accountId ?? null,
      error: selected?.error ?? null,
    });
    assert.equal(
      selectionResponse.status(),
      200,
      "Owner UI account selection failed; inspect instagram-owner-select-result.json.",
    );
    assert(uuid.test(selected?.data?.accountId));
    assert.equal(consentRedirects, 1);
    await page.reload();
    await expect(page.getByText(/controlled_browser/).first()).toBeVisible({
      timeout: 30_000,
    });
    await capture("instagram-owner-connection-reloaded");
    return {
      accountId: selected.data.accountId,
      flowId,
      controlledProviderConsentRedirects: consentRedirects,
      qualification:
        "Actual Clerk and owner UI; controlled provider consent/code and Meta HTTP. No real Meta login, App Review, operator approval or publication.",
    };
  } finally {
    await page.unroute(metaPattern, providerRedirect);
  }
}
