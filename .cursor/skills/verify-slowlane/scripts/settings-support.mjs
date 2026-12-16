/** Optional real authenticated UI journeys; no external contact is opened. */
export function settingsSupportJourneys({
  page,
  expect,
  api,
  action,
  saveRead,
  state,
  workspaceId,
  renamed,
  secondName,
  runId,
}) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const preferences = `/api/identity/workspaces/${workspaceId}/preferences`;
  async function switchWorkspace(name) {
    await page.locator(".workspace-select").click();
    await button(name).click();
    await expect(page.locator(".workspace-select")).toContainText(name);
  }
  async function savedPreference(label, operation) {
    const response = page.waitForResponse(
      (r) =>
        r.request().method() === "PATCH" &&
        new URL(r.url()).pathname === preferences,
    );
    await action(label, operation);
    const actual = await response;
    if (!actual.ok()) throw Error(`${label} returned HTTP ${actual.status()}`);
  }
  return [
    [
      "settings-language-persistence",
      async () => {
        await page.goto(`${state.url}/settings/language`);
        const language = page.getByRole("combobox", {
          name: "Language",
          exact: true,
        });
        await expect(language).toBeEnabled();
        const before = await api(preferences);
        const choice =
          before.workspace.language === "Spanish" ? "French" : "Spanish";
        await savedPreference("Save workspace writing language", () =>
          language.selectOption(choice),
        );
        await page.reload();
        await expect(language).toHaveValue(choice);
        const after = await api(preferences);
        expect(after.workspace.language).toBe(choice);
        expect(after.workspace.version).toBeGreaterThan(
          before.workspace.version,
        );
        await switchWorkspace(secondName);
        await expect(language).toHaveValue("English");
        await switchWorkspace(renamed);
        await expect(language).toHaveValue(choice);
        await saveRead("settings-language-persisted", {
          before,
          after,
          downstreamContent: "not exercised in this UI journey",
        });
      },
    ],
    [
      "settings-notification-intent",
      async () => {
        await page.goto(`${state.url}/settings/notifications`);
        const workspaceSwitch = page.getByRole("switch", {
          name: "Failed posts",
          exact: true,
        });
        const personalSwitch = page.getByRole("switch", {
          name: "Daily digest",
          exact: true,
        });
        await expect(workspaceSwitch).toBeEnabled();
        const before = await api(preferences);
        const workspaceValue = !before.workspace.failedPosts;
        const personalValue = !before.member.dailyDigest;
        await savedPreference("Save owner workspace notification intent", () =>
          workspaceSwitch.click(),
        );
        await expect(workspaceSwitch).toHaveAttribute(
          "aria-checked",
          String(workspaceValue),
        );
        await savedPreference("Save personal notification intent", () =>
          personalSwitch.click(),
        );
        await page.reload();
        await expect(workspaceSwitch).toHaveAttribute(
          "aria-checked",
          String(workspaceValue),
        );
        await expect(personalSwitch).toHaveAttribute(
          "aria-checked",
          String(personalValue),
        );
        const after = await api(preferences);
        expect(after.workspace.failedPosts).toBe(workspaceValue);
        expect(after.member.dailyDigest).toBe(personalValue);
        await saveRead("settings-notification-persisted", {
          before,
          after,
          delivery: "preference intent only; no message sent",
        });
      },
    ],
    [
      "settings-theme-tour",
      async () => {
        await page.goto(`${state.url}/settings`);
        const theme = page.getByRole("switch", {
          name: "Light mode",
          exact: true,
        });
        await expect(theme).toBeVisible();
        const original = await theme.getAttribute("aria-checked");
        await action("Toggle device theme", () => theme.click());
        await page.reload();
        await expect(theme).toHaveAttribute(
          "aria-checked",
          String(original !== "true"),
        );
        await action("Replay Settings tour", () =>
          button("Replay the tour").click(),
        );
        const destinations = [
          "/home",
          "/strategy",
          "/studio",
          "/radar",
          "/brand",
        ];
        for (let i = 0; i < destinations.length; i++) {
          const dialog = page.getByRole("dialog", {
            name: `Tour of Pitstop · ${i + 1} of 5`,
            exact: true,
          });
          await expect(dialog).toBeVisible();
          await expect(
            dialog.getByRole("link", { name: "Open page", exact: true }),
          ).toHaveAttribute("href", destinations[i]);
          await dialog
            .getByRole("button", {
              name: i === 4 ? "Done" : "Next",
              exact: true,
            })
            .click();
        }
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await button("Replay the tour").click();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await button("Replay the tour").click();
        await page
          .getByRole("dialog")
          .getByRole("link", { name: "Open page", exact: true })
          .click();
        await expect(page).toHaveURL(`${state.url}/home`);
        await expect(page.getByRole("dialog")).toHaveCount(0);
      },
    ],
    [
      "support-local-draft-scope",
      async () => {
        await page.goto(`${state.url}/support`);
        await expect(
          page.getByRole("link", { name: "Open support Discord", exact: true }),
        ).toHaveAttribute("href", "https://discord.gg/aaAQ9VzQ6j");
        await expect(
          page.getByRole("link", { name: "Draft an email", exact: true }),
        ).toHaveAttribute("href", "mailto:hello@usefastlane.ai");
        await button("Changelog").click();
        await page.getByText("Read details", { exact: true }).click();
        await expect(
          page.getByText(
            /The workspace brings Home, Strategy, Studio, Radar and Brand together/u,
          ),
        ).toBeVisible();
        await button("Feedback").click();
        const text = `Scoped local feedback ${runId}`;
        await expect(
          page.getByRole("textbox", { name: "Feedback draft", exact: true }),
        ).toBeVisible();
        await button("Idea").click();
        await page
          .getByRole("textbox", { name: "Feedback draft", exact: true })
          .fill(text);
        await action("Save local feedback draft", () =>
          button("Save draft").click(),
        );
        await page.reload();
        await expect(page.getByText(text, { exact: true })).toBeVisible();
        await expect(
          page.locator("article").filter({ hasText: text }),
        ).toContainText("Idea");
        await switchWorkspace(secondName);
        await expect(page.getByText(text, { exact: true })).toHaveCount(0);
        await switchWorkspace(renamed);
        await expect(page.getByText(text, { exact: true })).toBeVisible();
        await button("Edit draft").click();
        await page
          .getByRole("textbox", { name: "Feedback draft", exact: true })
          .fill(`${text} cancelled`);
        await button("Cancel edit").click();
        await expect(page.getByText(text, { exact: true })).toBeVisible();
        await saveRead("support-local-draft-boundary", {
          workspaceId,
          kind: "Idea",
          text,
          persistence:
            "browser local storage, scoped to actual account/workspace",
          externalContactOpened: false,
          sent: false,
        });
      },
    ],
  ];
}
