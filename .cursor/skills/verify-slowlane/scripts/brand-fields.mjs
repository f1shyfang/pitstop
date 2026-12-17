import { writeFile } from "node:fs/promises";
import path from "node:path";

/** Actual field controls, persisted reads and concurrent-tab CAS; no API writes. */
export async function verifyBrandFields({
  page,
  expect,
  api,
  action,
  capture,
  profilePath,
  runId,
  out,
}) {
  const fields = [
    ["Name", "name", 200],
    ["What you do", "whatYouDo", 4000],
    ["Country", "country", 100],
    ["What you sell", "whatYouSell", 4000],
    ["Price point", "pricePoint", 4000],
    ["Why they choose you", "whyChooseYou", 4000],
    ["Who buys", "whoBuys", 4000],
    ["Niche", "niche", 4000],
    ["Reviews", "reviews", 4000],
    ["Figures", "figures", 4000],
    ["Stock and dates", "stockAndDates", 4000],
    ["Logo", "logo", 4000],
    ["Colours", "colours", 4000],
    ["Other links", "otherLinks", 4000],
    ["Assets", "assets", 4000],
  ];
  const rows = [];
  const origin = new URL(page.url()).origin;
  const fieldButton = (target, label) =>
    target
      .locator("button.brand-field")
      .filter({ has: target.getByText(label, { exact: true }) })
      .first();
  const responseFor = (target) =>
    target.waitForResponse(
      (r) =>
        r.request().method() === "PATCH" &&
        new URL(r.url()).pathname === profilePath,
    );
  const persist = () =>
    writeFile(
      path.join(out, "brand-fields-results.json"),
      JSON.stringify({ fields: rows }, null, 2),
    );
  for (const [label, key, limit] of fields) {
    await page.goto(`${origin}/brand`);
    await expect(fieldButton(page, label)).toBeVisible();
    const before = await api(profilePath);
    await action(`Cancel ${label} edit`, async () => {
      await fieldButton(page, label).click();
      const dialog = page.getByRole("dialog", { name: label, exact: true });
      await dialog
        .getByRole("textbox", { name: label, exact: true })
        .fill(`Cancelled ${key} ${runId}`);
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    });
    const cancelled = await api(profilePath);
    expect(cancelled).toEqual(before);
    const value = `Controlled ${key} ${runId}`;
    await fieldButton(page, label).click();
    let dialog = page.getByRole("dialog", { name: label, exact: true });
    await dialog.getByRole("textbox", { name: label, exact: true }).fill(value);
    const save = responseFor(page);
    await action(`Save ${label}`, () =>
      dialog.getByRole("button", { name: "Save", exact: true }).click(),
    );
    const saved = await save;
    expect(saved.status()).toBe(200);
    await expect(dialog).toHaveCount(0);
    await page.reload();
    await expect(fieldButton(page, label)).toContainText(value);
    const after = await api(profilePath);
    expect(after.fields[key].value).toBe(value);
    expect(after.revision).toBe(before.revision + 1);
    await fieldButton(page, label).click();
    dialog = page.getByRole("dialog", { name: label, exact: true });
    const invalid = "x".repeat(limit + 1);
    await dialog
      .getByRole("textbox", { name: label, exact: true })
      .fill(invalid);
    const rejected = responseFor(page);
    await action(`Reject oversized ${label} without saving`, () =>
      dialog.getByRole("button", { name: "Save", exact: true }).click(),
    );
    const denied = await rejected;
    expect(denied.status()).toBe(400);
    await expect(
      dialog.getByRole("textbox", { name: label, exact: true }),
    ).toHaveValue(invalid);
    expect(await api(profilePath)).toEqual(after);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    rows.push({
      label,
      key,
      beforeRevision: before.revision,
      afterRevision: after.revision,
      cancelledWithoutWrite: true,
      saveStatus: saved.status(),
      rejectedStatus: denied.status(),
      oversizedDraftPreserved: true,
      value,
    });
    await persist();
  }
  await page.goto(`${origin}/brand`);
  await expect(fieldButton(page, "What you do")).toBeVisible();
  const original = await api(profilePath);
  await fieldButton(page, "What you do").click();
  const dialog = page.getByRole("dialog", { name: "What you do", exact: true });
  const heldDraft = `Held real tab edit ${runId}`;
  await dialog
    .getByRole("textbox", { name: "What you do", exact: true })
    .fill(heldDraft);
  const other = await page.context().newPage();
  try {
    await other.goto(`${origin}/brand`);
    await expect(fieldButton(other, "Country")).toBeVisible();
    await fieldButton(other, "Country").click();
    const otherDialog = other.getByRole("dialog", {
      name: "Country",
      exact: true,
    });
    const concurrentValue = `Concurrent country ${runId}`;
    await otherDialog
      .getByRole("textbox", { name: "Country", exact: true })
      .fill(concurrentValue);
    const concurrentSave = responseFor(other);
    await action(
      "Save concurrent country through second real tab",
      () =>
        otherDialog.getByRole("button", { name: "Save", exact: true }).click(),
      other,
    );
    expect((await concurrentSave).status()).toBe(200);
    const stale = responseFor(page);
    await action("Submit held stale Brand field", () =>
      dialog.getByRole("button", { name: "Save", exact: true }).click(),
    );
    expect((await stale).status()).toBe(409);
    await expect(
      dialog.getByRole("textbox", { name: "What you do", exact: true }),
    ).toHaveValue(heldDraft);
    let current = await api(profilePath);
    expect(current.fields.country.value).toBe(concurrentValue);
    expect(current.fields.whatYouDo.value).toBe(
      original.fields.whatYouDo.value,
    );
    await capture("brand-fields-stale-draft-preserved");
    const reloadResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === profilePath,
    );
    await dialog
      .getByRole("button", { name: "Reload current version", exact: true })
      .click();
    const reloadedResponse = await reloadResponse;
    expect(reloadedResponse.status()).toBe(200);
    const reloadedPayload = await reloadedResponse.json();
    const reloaded = reloadedPayload.data ?? reloadedPayload;
    expect(reloaded.revision).toBeGreaterThan(original.revision);
    // Observe the actual new profile rendered in this tab before retrying.
    // The preserved draft alone can still be visible while reload is pending.
    await expect(fieldButton(page, "Country")).toContainText(concurrentValue);
    await expect(
      dialog.getByRole("textbox", { name: "What you do", exact: true }),
    ).toHaveValue(heldDraft);
    const save = dialog.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeDisabled();
    await expect(dialog).toContainText(
      `Current saved value: ${reloaded.fields.whatYouDo.value}`,
    );
    await action("Apply held text to the reviewed Brand version", () =>
      dialog
        .getByRole("button", {
          name: "Apply my draft to the reviewed version",
          exact: true,
        })
        .click(),
    );
    await expect(save).toBeEnabled();
    await expect(
      dialog.getByRole("textbox", { name: "What you do", exact: true }),
    ).toHaveValue(heldDraft);
    expect(await api(profilePath)).toEqual(reloaded);
    const [retried] = await Promise.all([
      responseFor(page),
      action("Save explicitly rebased Brand draft", () => save.click()),
    ]);
    await writeFile(
      path.join(out, "brand-fields-rebase-response.json"),
      JSON.stringify(
        {
          reloadStatus: reloadedResponse.status(),
          loadedRevision: reloaded.revision,
          retryExpectedRevision: retried.request().postDataJSON()
            .expectedRevision,
          retryStatus: retried.status(),
          response: await retried.json(),
        },
        null,
        2,
      ),
    );
    expect(retried.status()).toBe(200);
    expect(retried.request().postDataJSON().expectedRevision).toBe(
      reloaded.revision,
    );
    await page.reload();
    await expect(fieldButton(page, "What you do")).toContainText(heldDraft);
    current = await api(profilePath);
    expect(current.revision).toBe(reloaded.revision + 1);
    expect(current.fields.country.value).toBe(concurrentValue);
    expect(current.fields.whatYouDo.value).toBe(heldDraft);
    await writeFile(
      path.join(out, "brand-fields-rebased-read.json"),
      JSON.stringify(
        {
          originalRevision: original.revision,
          concurrentSaveStatus: 200,
          staleSaveStatus: 409,
          rebasedSaveStatus: 200,
          current,
        },
        null,
        2,
      ),
    );
  } finally {
    await other.close();
  }
}
