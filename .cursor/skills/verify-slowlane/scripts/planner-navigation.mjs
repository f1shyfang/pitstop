// Additional UI-only draft. Keep the original approval and scheduling subject intact.
export function plannerNavigation({
  page,
  other,
  expect,
  state,
  workspaceId,
  renamed,
  secondName,
  audienceName,
  audienceId,
  selectedAngles,
  api,
  action,
  capture,
  saveRead,
}) {
  const button = (name, target = page) =>
    target.getByRole("button", { name, exact: true });
  const captions = (target) =>
    target.getByRole("switch", { name: "Spoken captions" });
  const matches = (path, method) => (response) =>
    response.request().method() === method &&
    new URL(response.url()).pathname === path;
  const campaigns = "/api/planning/campaigns";
  let current;
  const detail = (target = page) => api(`${campaigns}/${current.id}`, target);
  const save = async (label, patch, target = page, stale = false) => {
    const [response] = await Promise.all([
      target.waitForResponse(matches(`${campaigns}/${current.id}`, "PATCH")),
      action(`Planner: ${label}`, () => button(label, target).click(), target),
    ]);
    expect(response.request().postDataJSON()).toMatchObject(patch);
    const result = await response.json();
    if (stale) {
      expect(response.status()).toBe(409);
      expect(result.error).toMatchObject({
        code: "CONFLICT",
        message: "Campaign changed. Reload to keep both edits.",
      });
      await expect(
        target.getByRole("alert").filter({ hasText: result.error.message }),
      ).toBeVisible();
      expect(await detail(target)).toEqual(current);
      return;
    }
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON().expectedVersion).toBe(
      current.version,
    );
    expect(result.data).toMatchObject({
      id: current.id,
      version: current.version + 1,
    });
    const persisted = await detail(target);
    expect(persisted).toMatchObject({
      ...patch,
      state: "draft",
      audienceId,
      version: result.data.version,
    });
    current = persisted;
    await saveRead(`planner-version-${current.version}`, current);
  };
  const switchTo = async (name) => {
    await page.locator(".workspace-select").click();
    await action(`Switch open planner to ${name}`, () => button(name).click());
    await expect(page.locator(".workspace-select")).toContainText(name);
  };
  const open = async (target) => {
    await target.goto(`${state.url}/strategy`);
    const link = target.locator(`a[href="/strategy/campaign/${current.id}"]`);
    await expect(link).toContainText(`draft · version ${current.version}`);
    await action(
      "Resume the exact planner version",
      () => link.click(),
      target,
    );
    await expect(button("4 Format and pace", target)).toHaveClass("active");
    expect(await detail(target)).toEqual(current);
  };
  const choices = async (target, { format, pace, spokenCaptions }) => {
    await expect(button(format, target)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(button(pace, target)).toHaveAttribute("aria-pressed", "true");
    await expect(captions(target)).toBeChecked({ checked: spokenCaptions });
  };
  const order = [2, 0, 4, 1, 3].map((index) => selectedAngles[index]);
  const angleIds = order.map((item) => item.id);
  const angleCheck = (name) =>
    page.getByRole("checkbox", { name: new RegExp(name) });
  return {
    async navigation() {
      await page.goto(`${state.url}/strategy`);
      await page.getByRole("button", { name: /^\d+ audiences$/ }).click();
      const audience = page
        .getByRole("dialog")
        .locator(".info-row")
        .filter({ has: page.getByText(audienceName, { exact: true }) });
      await action("Start campaign on the audience card", () =>
        audience.getByRole("link", { name: "Start campaign" }).click(),
      );
      await page.waitForURL(`${state.url}/strategy/${audienceId}/plan`);
      const before = await api(campaigns);
      const [response] = await Promise.all([
        page.waitForResponse(matches(campaigns, "POST")),
        action("Open the selected audience planner", () =>
          button("Open planner").click(),
        ),
      ]);
      expect(response.status()).toBe(200);
      expect(response.request().postDataJSON()).toEqual({ audienceId });
      current = (await response.json()).data;
      expect(current).toMatchObject({
        state: "draft",
        audienceId,
        audienceSnapshot: { label: audienceName },
        currentStep: 1,
      });
      await page.waitForURL(`${state.url}/strategy/campaign/${current.id}`);
      await expect(
        page.getByRole("combobox", { name: "Audience", exact: true }),
      ).toHaveValue(audienceId);
      const after = await api(campaigns);
      expect(after.items).toHaveLength(before.items.length + 1);
      expect(
        after.items
          .filter((c) => !before.items.some((b) => b.id === c.id))
          .map((c) => c.id),
      ).toEqual([current.id]);
      for (const item of order) await angleCheck(item.name).check();
      await save("4 Format and pace", { angleIds, currentStep: 4 });
      await expect(button("video")).toBeVisible();
      const secondary = (await api("/api/identity/workspaces")).items.find(
        (item) => item.name === secondName,
      );
      const [denied] = await Promise.all([
        page.waitForResponse(
          (r) =>
            matches(`${campaigns}/${current.id}`, "GET")(r) &&
            new URL(r.url()).searchParams.get("workspaceId") === secondary.id,
        ),
        switchTo(secondName),
      ]);
      expect(denied.status()).toBe(404);
      await expect(
        page.getByRole("heading", { name: "Campaign unavailable" }),
      ).toBeVisible();
      await expect(page.getByText(audienceName, { exact: false })).toHaveCount(
        0,
      );
      await capture("planner-workspace-denied");
      await page.goto(`${state.url}/strategy`);
      await expect(
        page.getByText("No campaign drafts yet", { exact: true }),
      ).toBeVisible();
      await expect(page.locator('a[href^="/strategy/campaign/"]')).toHaveCount(
        0,
      );
      await capture("planner-workspace-empty");
      await switchTo(renamed);
      await open(page);
      await open(other);
      await capture("planner-second-session", other);
      await saveRead("planner-audience-entry", {
        snapshot: current.audienceSnapshot,
        denied: denied.status(),
        sameDraftBothSessions: true,
      });
    },
    async preferences() {
      const initialVersion = current.version;
      const video = { format: "video", pace: "daily", spokenCaptions: true };
      const slides = {
        format: "slideshow",
        pace: "twice_daily",
        spokenCaptions: false,
      };
      const mix = { format: "mix", pace: "three_weekly", spokenCaptions: true };
      await button(video.format).click();
      await button(video.pace).click();
      await captions(page).click();
      await save("Back", { ...video, angleIds, currentStep: 3 });
      await expect(button("3 Accounts")).toHaveClass("active");
      await page.reload();
      await expect(button("3 Accounts")).toHaveClass("active");
      await save("Save and continue", { ...video, angleIds, currentStep: 4 });
      await choices(page, video);
      await capture("planner-video-daily");
      await button(slides.format, other).click();
      await button(slides.pace, other).click();
      await captions(other).click();
      await captions(other).click();
      await save(
        "Save and continue",
        {
          expectedVersion: initialVersion,
          ...slides,
          angleIds,
          currentStep: 5,
        },
        other,
        true,
      );
      await choices(other, slides);
      await capture("planner-stale-unsaved", other);
      await other.reload();
      await choices(other, video);
      await button(slides.format).click();
      await button(slides.pace).click();
      await captions(page).click();
      await save("5 Review", { ...slides, angleIds, currentStep: 5 });
      await page.reload();
      const fields = page.locator(".planner-step dl dd");
      await expect(fields.nth(5)).toHaveText(slides.format);
      await expect(fields.nth(6)).toHaveText(slides.pace);
      await expect(fields.nth(7)).toHaveText("Off");
      await capture("planner-slideshow-twice-daily");
      await save("Back", { ...slides, angleIds, currentStep: 4 });
      await choices(page, slides);
      await button(mix.format).click();
      await button(mix.pace).click();
      await captions(page).click();
      await save("Save and continue", { ...mix, angleIds, currentStep: 5 });
      await other.reload();
      await expect(other.locator(".planner-step dl dd").nth(5)).toHaveText(
        mix.format,
      );
      await expect(other.locator(".planner-step dl dd").nth(6)).toHaveText(
        mix.pace,
      );
      await expect(other.locator(".planner-step dl dd").nth(7)).toHaveText(
        "On",
      );
      expect(await detail(other)).toEqual(current);
      await capture("planner-mix-second-session", other);
    },
    async olderAngles() {
      await save("1 Angles", { angleIds, currentStep: 1 });
      // The production list returns 25 newest angles. Leave three selected
      // angles on page two, interleaved with the two still on page one.
      const input = (name) => page.getByRole("textbox", { name, exact: true });
      for (let index = 1; index <= 23; index++) {
        const name = `Paging example ${String(index).padStart(2, "0")}`;
        await input("Angle name").fill(name);
        await input("What it says").fill(`Paging example number ${index}`);
        await action(`Create and deselect ${name}`, async () => {
          await button("Add angle").click();
          await expect(angleCheck(name)).toBeChecked();
          await angleCheck(name).uncheck();
        });
      }
      await save("1 Angles", { angleIds, currentStep: 1 });
      await page.reload();
      const selected = page
        .getByRole("region", { name: "Selected angles in this draft" })
        .getByRole("listitem");
      const first = await api(`/api/planning/angles?audienceId=${audienceId}`);
      expect(first.items).toHaveLength(25);
      expect(first.nextCursor).toBeTruthy();
      const loaded = (item) => first.items.some((row) => row.id === item.id);
      const missing = order.filter((item) => !loaded(item));
      expect(missing).toHaveLength(3);
      const partial = (status, review) =>
        order.map((item, index) =>
          loaded(item)
            ? review
              ? `${item.name}: ${item.description}`
              : item.name
            : `Selected angle ${index + 1} (${status})`,
        );
      await expect(selected).toHaveCount(order.length);
      await expect(selected).toContainText(partial("Not loaded yet", false));
      await capture("planner-partial-angles");
      const isOlder = (request) => {
        const { pathname, searchParams } = new URL(request.url());
        return (
          request.method() === "GET" &&
          pathname === "/api/planning/angles" &&
          searchParams.get("workspaceId") === workspaceId &&
          searchParams.get("audienceId") === audienceId &&
          !!searchParams.get("cursor")
        );
      };
      const loadMore = async (label) => {
        const [response] = await Promise.all([
          page.waitForResponse((r) => isOlder(r.request())),
          action(label, () => button(label).click()),
        ]);
        expect(response.status()).toBe(200);
        const older = (await response.json()).data;
        expect(older.items).toEqual(
          [...missing].sort(
            (a, b) => selectedAngles.indexOf(b) - selectedAngles.indexOf(a),
          ),
        );
        expect(older.nextCursor).toBeNull();
        expect(await detail()).toEqual(current);
        return response.url();
      };
      await loadMore("Load more angles");
      await expect(selected).toContainText(order.map((item) => item.name));
      for (const item of order)
        await expect(angleCheck(item.name)).toBeChecked();
      await save("5 Review", { angleIds, currentStep: 5 });
      await page.reload();
      const summary = page
        .locator(".planner-step dl dd")
        .nth(2)
        .getByRole("listitem");
      await expect(summary).toHaveCount(order.length);
      await expect(summary).toContainText(partial("Not loaded yet", true));
      // Save while details are incomplete. No application requests are mocked.
      await save("Save draft", { angleIds, currentStep: 5 });
      let failed;
      // Simulate a transient transport outage in this Chromium tab only.
      // Toggling the OS online state also remounts the app's Identity scope.
      const transport = await page.context().newCDPSession(page);
      try {
        await transport.send("Network.emulateNetworkConditionsByRule", {
          offline: true,
          matchedNetworkConditions: [
            {
              urlPattern: "",
              offline: true,
              latency: 0,
              downloadThroughput: -1,
              uploadThroughput: -1,
            },
          ],
        });
        [failed] = await Promise.all([
          page.waitForEvent("requestfailed", { predicate: isOlder }),
          action("Load more angle details while offline", () =>
            button("Load more angle details").click(),
          ),
        ]);
      } finally {
        await transport.detach();
      }
      expect(failed.failure()?.errorText).toBe(
        "net::ERR_INTERNET_DISCONNECTED",
      );
      await expect(summary).toContainText(partial("Details need retry", true));
      await capture("planner-offline-older-angles");
      expect(await loadMore("Retry angle details")).toBe(failed.url());
      const full = order.map((item) => `${item.name}: ${item.description}`);
      await expect(summary).toContainText(full);
      await expect(button("Load more angle details")).toHaveCount(0);
      await page.reload();
      await expect(summary).toContainText(partial("Not loaded yet", true));
      await loadMore("Load more angle details");
      await expect(summary).toContainText(full);
      await saveRead("planner-ordered-angles", {
        angleIds,
        olderIds: missing.map((item) => item.id),
        orderedDescriptions: full,
        retriedSameCursor: true,
        version: current.version,
      });
    },
  };
}
