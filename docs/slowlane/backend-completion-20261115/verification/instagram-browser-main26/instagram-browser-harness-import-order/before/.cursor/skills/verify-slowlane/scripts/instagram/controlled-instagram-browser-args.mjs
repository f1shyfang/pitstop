/** Only the explicit controlled-Instagram browser journey uses these rules. */
export function combinedControlledInstagramBrowserArgs(existingR2Args) {
  if (
    !Array.isArray(existingR2Args) ||
    !existingR2Args.includes("--no-proxy-server")
  )
    throw Error("original_R2_browser_arguments_required");
  const flag = "--host-resolver-rules=",
    indices = existingR2Args
      .map((arg, i) => (arg.startsWith(flag) ? i : -1))
      .filter((i) => i >= 0);
  if (indices.length !== 1)
    throw Error("one_existing_R2_resolver_flag_required");
  const at = indices[0],
    rules = existingR2Args[at]
      .slice(flag.length)
      .split(",")
      .map((rule) => rule.trim());
  if (!rules.includes("MAP *.r2.cloudflarestorage.com ~NOTFOUND"))
    throw Error("original_R2_DNS_deny_required");
  for (const host of [
    "facebook.com",
    "*.facebook.com",
    "instagram.com",
    "*.instagram.com",
  ]) {
    const rule = `MAP ${host} ~NOTFOUND`;
    if (!rules.includes(rule)) rules.push(rule);
  }
  return existingR2Args.map((arg, i) =>
    i === at ? flag + rules.join(", ") : arg,
  );
}
