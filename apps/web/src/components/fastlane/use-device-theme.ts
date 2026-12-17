import { useCallback, useEffect, useState } from "react";

const themeKey = "fastlane:dark";
const warnings = {
  read: {
    message: "We couldn’t load your theme from this device.",
    action: "Retry loading theme",
  },
  save: {
    message:
      "We couldn’t save your theme on this device. It may change when you reload.",
    action: "Retry saving theme",
  },
  invalid: {
    message: "The saved theme on this device is invalid. Light mode is on.",
    action: "Save light mode",
  },
};

export function useDeviceTheme() {
  const [dark, applyTheme] = useState(false);
  const [issue, setIssue] = useState<keyof typeof warnings | null>(null);

  const loadTheme = useCallback(() => {
    try {
      const saved = localStorage.getItem(themeKey)?.trim();
      const valid =
        saved === undefined || saved === "true" || saved === "false";
      applyTheme(saved === "true");
      setIssue(valid ? null : "invalid");
    } catch {
      setIssue("read");
    }
  }, []);

  useEffect(loadTheme, [loadTheme]);

  function setDark(next: boolean) {
    applyTheme(next);
    try {
      localStorage.setItem(themeKey, JSON.stringify(next));
      setIssue(null);
    } catch {
      setIssue("save");
    }
  }

  const warning = issue && {
    ...warnings[issue],
    retry: issue === "read" ? loadTheme : () => setDark(dark),
  };
  return { dark, setDark, warning };
}
