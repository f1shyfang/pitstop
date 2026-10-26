import { relative, resolve, sep } from "node:path";

export function webRelativeWorkPath(
  webRoot: string,
  candidate: string,
): string {
  const workRoot = resolve(webRoot, "scripts/recovery/.work");
  const absolute = resolve(candidate);
  if (!absolute.startsWith(`${workRoot}${sep}`)) {
    throw new Error(`Recovery path must be inside ${workRoot}`);
  }
  return `./${relative(webRoot, absolute).split(sep).join("/")}`;
}

export function assertWorkRelativePath(
  webRoot: string,
  candidate: string,
): string {
  if (!candidate.startsWith("./"))
    throw new Error("Recovery config path must be relative to the web root");
  return webRelativeWorkPath(webRoot, resolve(webRoot, candidate));
}
