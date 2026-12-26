// Exercise both lists through the actual forms. Read back the saved profile
// separately so a successful render alone cannot satisfy the ordering check.
export async function verifyGuidance({
  page,
  expect,
  api,
  action,
  capture,
  profilePath,
  runId,
}) {
  const path = profilePath.replace(/\/profile$/, "/rules");
  const saved = async (kind) =>
    (await api(profilePath)).rules
      .filter((rule) => rule.kind === kind)
      .sort((a, b) => a.ordinal - b.ordinal);
  const retained = [];
  for (const [kind, label] of [
    ["do", "Do"],
    ["dont", "Don't"],
  ]) {
    const input = page.getByRole("textbox", {
      name: `Add a ${kind} rule`,
      exact: true,
    });
    const list = page.locator(".rules").filter({ has: input });
    const rows = list.locator(".info-row > span");
    const add = list.getByRole("button", { name: "Add", exact: true });
    const texts = Array.from(
      { length: 10 },
      (_, i) => `${label} use example ${i + 1} ${runId}`,
    );
    const submit = async (text) =>
      action(`Add rule ${text}`, async () => {
        await input.fill(text);
        const [response] = await Promise.all([
          page.waitForResponse(
            (r) =>
              r.request().method() === "POST" &&
              new URL(r.url()).pathname === path,
          ),
          add.click(),
        ]);
        expect(response.ok()).toBeTruthy();
        await expect(input).toHaveValue("");
      });
    await submit(texts[0]);
    const first = await saved(kind);
    expect(first).toHaveLength(1);
    await submit(texts[0].toUpperCase().replace(" USE ", "   USE "));
    await expect(rows).toHaveText([texts[0]]);
    expect(await saved(kind)).toEqual(first);
    for (const text of texts.slice(1)) await submit(text);
    await input.fill(`Excess rule ${runId}`);
    await expect(add).toBeDisabled();
    await expect(list.getByText("10 of 10", { exact: true })).toBeVisible();
    await capture(`brand-${kind}-capacity`);
    await page.reload();
    await expect(rows).toHaveText(texts);
    const full = await saved(kind);
    expect(full.map((rule) => rule.text)).toEqual(texts);
    expect(full[0].id).toEqual(first[0].id);

    await action(`Remove first ${label} rule`, async () => {
      const [response] = await Promise.all([
        page.waitForResponse(
          (r) =>
            r.request().method() === "DELETE" &&
            new URL(r.url()).pathname === `${path}/${full[0].id}`,
        ),
        list
          .getByRole("button", {
            name: `Remove ${label}: ${texts[0]}`,
            exact: true,
          })
          .click(),
      ]);
      expect(response.ok()).toBeTruthy();
    });
    await expect(rows).toHaveText(texts.slice(1));
    await page.reload();
    await expect(rows).toHaveText(texts.slice(1));
    const remaining = await saved(kind);
    expect(remaining).toEqual(
      full.slice(1).map((rule, ordinal) => ({ ...rule, ordinal })),
    );
    retained.push({ kind, rows, rules: remaining });
    await input.fill(`Available again ${runId}`);
    await expect(add).toBeEnabled();
    await input.clear();
    await capture(`brand-${kind}-removed-reloaded`);
  }

  // The last reload must include both lists. Mutating Don't must never
  // replace, renumber or drop the Do records checked in the first pass.
  const { rules } = await api(profilePath);
  for (const list of retained) {
    await expect(list.rows).toHaveText(list.rules.map((rule) => rule.text));
    expect(
      rules
        .filter((rule) => rule.kind === list.kind)
        .sort((a, b) => a.ordinal - b.ordinal),
    ).toEqual(list.rules);
  }
}
