export class IntelligenceError extends Error {
  constructor(
    readonly code: "unavailable" | "validation" | "conflict" | "not_found",
    readonly reason: string = code,
  ) {
    super(reason);
  }
}

export function normalizeName(value: string): string {
  const name = value.normalize("NFKC").trim();
  if (
    !name ||
    name.length > 160 ||
    [...name].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    throw new IntelligenceError("validation", "invalid_name");
  return name;
}

export function normalizeWebsite(
  input: string | null | undefined,
): string | null {
  if (!input?.trim()) return null;
  const raw = input.trim();
  const url = new URL(
    /^[a-z][a-z\d+.-]*:\/\//iu.test(raw) ? raw : `https://${raw}`,
  );
  const host = url.hostname.toLowerCase();
  const blocked =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "::1" ||
    /^127\./u.test(host) ||
    /^10\./u.test(host) ||
    /^192\.168\./u.test(host) ||
    /^169\.254\./u.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./u.test(host);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    blocked ||
    (url.port && !["80", "443"].includes(url.port))
  )
    throw new IntelligenceError("validation", "invalid_website");
  if (
    (url.protocol === "https:" && url.port === "443") ||
    (url.protocol === "http:" && url.port === "80")
  )
    url.port = "";
  url.pathname = url.pathname.replace(/\/$/u, "") || "/";
  return url.toString().replace(/\/$/u, "");
}
