export function localToolEnv(
  extra: Record<string, string | undefined> = {},
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { NODE_ENV: "development" };
  for (const key of [
    "PATH",
    "HOME",
    "TMPDIR",
    "TMP",
    "TEMP",
    "LANG",
    "LC_ALL",
  ] as const) {
    const value = process.env[key];
    if (value !== undefined) result[key] = value;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}
