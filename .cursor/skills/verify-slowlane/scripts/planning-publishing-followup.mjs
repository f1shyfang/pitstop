// Exercise the saved records only after proving the original approval and job.
export async function challengeApprovedBrief({
  page,
  reviewTab,
  expect,
  api,
  action,
  capture,
  saveRead,
  campaignURL,
  campaignDetail,
}) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto(campaignURL);
  const approved = await campaignDetail();
  expect(approved.state).toBe("approved");
  const path = `/api/planning/campaigns/${approved.id}`;
  const original = await api(`/api/planning/briefs/${approved.reviewBriefId}`);
  await action("Revise approved brief", () => button("Revise").click());
  await expect(button("Submit brief for review")).toBeEnabled();
  const revised = await campaignDetail();
  await saveRead("campaign-revised", revised);
  expect(revised).toMatchObject({
    state: "draft",
    reviewBriefId: null,
    version: approved.version + 1,
    angleIds: approved.angleIds,
    accountRefs: approved.accountRefs,
  });
  await capture("campaign-revised");
  const [stale] = await Promise.all([
    reviewTab.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        new URL(r.url()).pathname === `${path}/approve`,
    ),
    action("Attempt approval from the original review tab", () =>
      reviewTab.getByRole("button", { name: "Approve brief" }).click(),
    ),
  ]);
  expect(stale.request().postDataJSON().briefId).toBe(original.id);
  await saveRead("rejected-approval", {
    briefId: original.id,
    status: stale.status(),
    error: (await stale.json()).error,
  });
  expect([403, 409]).toContain(stale.status());
  await expect(reviewTab.getByRole("alert").first()).toBeVisible();
  expect(await campaignDetail()).toEqual(revised);
  await action("Submit next brief revision", () =>
    button("Submit brief for review").click(),
  );
  await expect(button("Approve brief")).toBeEnabled();
  const next = await campaignDetail();
  expect(next.state).toBe("review");
  expect(next.reviewBriefId).toBeTruthy();
  expect(next.reviewBriefId).not.toBe(original.id);
  expect(await api(`/api/planning/briefs/${original.id}`)).toEqual(original);
  await action("Archive new brief revision", () => button("Archive").click());
  await page.waitForURL("**/strategy");
  await page.goto(campaignURL);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Campaign archived" }),
  ).toBeVisible();
  await expect(page.getByText(/Immutable brief revision/)).toBeVisible();
  await expect(page.locator(".planner-step button")).toHaveCount(0);
  const archived = await campaignDetail();
  await saveRead("archived-campaign", archived);
  expect(archived).toMatchObject({
    state: "archived",
    reviewBriefId: next.reviewBriefId,
  });
}

export async function changeCalendarSchedule({
  page,
  expect,
  api,
  action,
  capture,
  saveRead,
  scheduledPlacement,
  workspaceId,
}) {
  const { placementId, scheduledAt } = scheduledPlacement;
  const button = (name) => page.getByRole("button", { name, exact: true });
  const zone = page.getByRole("combobox", { name: "Display timezone" });
  const title = page.locator(".calendar-toolbar h2");
  const today = () => new Date().toISOString().slice(0, 10);
  const day = (date) =>
    page.getByRole("button", { name: new RegExp(`^${date}(, Today)?$`) });
  const path = `/api/publishing/workspaces/${workspaceId}/placements`;
  const command = async (suffix, label) => {
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname === `${path}/${suffix}`,
      ),
      action(label, () => button(label).click()),
    ]);
    const result = await response.json();
    await saveRead(`calendar-${suffix.replace("/", "-")}`, result);
    expect(response.ok()).toBe(true);
    expect(result.data.placementId).toBe(placementId);
    return result.data;
  };
  const openSchedule = async (date) => {
    await zone.selectOption("UTC");
    await button("Today").click();
    if (date.slice(0, 7) !== today().slice(0, 7))
      await page.getByTitle("Next month").click();
    await expect(day(date)).toContainText(/placement/);
    await day(date).click();
    // A caption edit left an unconfirmed draft on the same day.
    await page
      .getByText(/· scheduled/)
      .locator("..")
      .getByRole("button", { name: "Manage schedule" })
      .click();
    await expect(button("Cancel saved placement")).toBeEnabled();
  };
  await button("Today").click();
  await expect(day(today())).toHaveAccessibleName(`${today()}, Today`);
  const month = await title.textContent();
  await action("Previous month", () =>
    page.getByTitle("Previous month").click(),
  );
  await expect(title).not.toHaveText(month);
  await action("Next month", () => page.getByTitle("Next month").click());
  await expect(title).toHaveText(month);
  await page.getByTitle("Next month").click();
  await expect(title).not.toHaveText(month);
  await action("Return to Today", () => button("Today").click());
  await expect(title).toHaveText(month);
  await zone.selectOption("Asia/Tokyo");
  await expect(
    page.getByText(/Calendar days and times follow Asia\/Tokyo/),
  ).toBeVisible();
  await capture("calendar-tokyo");
  await openSchedule(scheduledAt.slice(0, 10));
  const local = page.getByLabel("New local publishing time");
  const timeZone = page.getByLabel("Publishing timezone");
  const review = button("Review new publishing time");
  // Known US Eastern DST gap and fold, independent of the machine's timezone.
  await timeZone.fill("America/New_York");
  await local.fill("2099-03-08T02:30");
  await expect(page.getByText(/local time does not exist/)).toBeVisible();
  await expect(review).toBeDisabled();
  await capture("calendar-dst-gap");
  await local.fill("2099-11-01T01:30");
  const offset = page.getByLabel("UTC offset", { exact: true });
  await expect(review).toBeDisabled();
  await expect(offset.getByRole("option")).toContainText(["-04:00", "-05:00"]);
  await offset.selectOption("-05:00");
  await expect(review).toBeEnabled();
  await capture("calendar-dst-fold");
  const later = new Date(Date.parse(scheduledAt) + 3600000).toISOString();
  await timeZone.fill("UTC");
  await local.fill(later.slice(0, 16));
  const reviewed = await command(
    "reschedule/review",
    "Review new publishing time",
  );
  expect(reviewed.revision).toBeGreaterThan(scheduledPlacement.revision);
  expect(Date.parse(reviewed.snapshot.scheduledAt)).toBe(Date.parse(later));
  await capture("calendar-reschedule-review");
  const confirmed = await command("confirm", "Confirm new publishing time");
  expect(confirmed.state).toBe("scheduled");
  expect(confirmed.revision).toBe(reviewed.revision);
  await page.reload();
  await openSchedule(later.slice(0, 10));
  const changed = await api(`${path}/${placementId}/editor`);
  await saveRead("calendar-rescheduled", changed);
  expect(changed.revision).toBe(confirmed.revision);
  expect(Date.parse(changed.scheduledAt)).toBe(Date.parse(later));
  await capture("calendar-rescheduled");
  await command("cancel", "Cancel saved placement");
  await page.reload();
  await zone.selectOption("UTC");
  const cancelled = await api(`${path}/${placementId}/editor`);
  await saveRead("calendar-cancelled", cancelled);
  expect(cancelled).toMatchObject({ state: "cancelled", canCancel: false });
}
