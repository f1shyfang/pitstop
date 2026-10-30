import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import type { BrandExtractionSuggestion } from "../domain/model";
import { validateWebsite } from "../domain/model";

const MAX_BYTES = 2 * 1024 * 1024;
const REDIRECT_LIMIT = 3;
const REQUEST_TIMEOUT_MS = 15_000;
// Kept below the internal job route's 20 second wall-clock budget, including
// DNS resolution, redirects, body transfer, and parsing.
const TOTAL_TIMEOUT_MS = 15_000;
export const WEBSITE_EXTRACTOR_VERSION = "public-metadata-v1";

export type WebsiteSuggestion = BrandExtractionSuggestion;

export type WebsiteExtraction = {
  adapterVersion: string;
  sourceUrl: string;
  retrievedAt: string;
  suggestions: WebsiteSuggestion[];
};

type PublicAddress = { address: string; family: 4 | 6 };
type SafeFetchResult = { finalUrl: string; contentType: string; body: string };
type FetchDependencies = {
  resolve?: (hostname: string) => Promise<PublicAddress[]>;
  request?: (
    url: URL,
    addresses: PublicAddress[],
    timeoutMs: number,
    byteLimit: number,
  ) => Promise<{
    status: number;
    headers: Record<string, string | string[] | undefined>;
    body: Buffer;
  }>;
  now?: () => Date;
};

function ipv4Octets(input: string): number[] | null {
  if (isIP(input) !== 4) return null;
  return input.split(".").map(Number);
}

function ipv4InSubnet(
  ip: number[],
  address: number[],
  prefix: number,
): boolean {
  const value = ip.reduce((acc, octet) => ((acc << 8) | octet) >>> 0, 0);
  const base = address.reduce((acc, octet) => ((acc << 8) | octet) >>> 0, 0);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (value & mask) === (base & mask);
}

function ipv6Words(input: string): number[] | null {
  if (isIP(input) !== 6 || input.includes("%")) return null;
  let value = input.toLowerCase();
  if (value.includes(".")) {
    const split = value.lastIndexOf(":");
    const octets = ipv4Octets(value.slice(split + 1));
    if (!octets) return null;
    value = `${value.slice(0, split)}:${((octets[0] << 8) | octets[1]).toString(16)}:${((octets[2] << 8) | octets[3]).toString(16)}`;
  }
  const [leftRaw, rightRaw] = value.split("::");
  const left = leftRaw
    ? leftRaw.split(":").map((part) => Number.parseInt(part, 16))
    : [];
  const right = rightRaw
    ? rightRaw.split(":").map((part) => Number.parseInt(part, 16))
    : [];
  const missing = 8 - left.length - right.length;
  const words = value.includes("::")
    ? [...left, ...Array(missing).fill(0), ...right]
    : left;
  return words.length === 8 &&
    words.every((word) => Number.isInteger(word) && word >= 0 && word <= 0xffff)
    ? words
    : null;
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const ip = ipv4Octets(address);
    if (!ip) return false;
    const blocked: Array<[number[], number]> = [
      [[0, 0, 0, 0], 8],
      [[10, 0, 0, 0], 8],
      [[100, 64, 0, 0], 10],
      [[127, 0, 0, 0], 8],
      [[169, 254, 0, 0], 16],
      [[172, 16, 0, 0], 12],
      [[192, 0, 0, 0], 24],
      [[192, 0, 2, 0], 24],
      [[168, 63, 129, 16], 32], // Azure WireServer virtual platform endpoint.
      [[192, 88, 99, 0], 24],
      [[192, 168, 0, 0], 16],
      [[198, 18, 0, 0], 15],
      [[198, 51, 100, 0], 24],
      [[203, 0, 113, 0], 24],
      [[224, 0, 0, 0], 4],
    ];
    return (
      !blocked.some(([base, prefix]) => ipv4InSubnet(ip, base, prefix)) &&
      ip[0] < 240
    );
  }
  if (family !== 6) return false;
  const words = ipv6Words(address);
  if (!words) return false;
  // IPv4-mapped addresses inherit IPv4 restrictions.
  if (words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff) {
    return isPublicAddress(
      `${words[6] >>> 8}.${words[6] & 255}.${words[7] >>> 8}.${words[7] & 255}`,
    );
  }
  // Restrict IPv6 to global unicast and reject well-known special/documentation ranges.
  const globalUnicast = (words[0] & 0xe000) === 0x2000;
  const documentation = words[0] === 0x2001 && words[1] === 0x0db8;
  const documentationV2 = words[0] === 0x3fff && (words[1] & 0xf000) === 0;
  const transition = words[0] === 0x2002;
  const protocolAssignment = words[0] === 0x2001 && words[1] < 0x0200;
  return (
    globalUnicast &&
    !documentation &&
    !documentationV2 &&
    !transition &&
    !protocolAssignment
  );
}

async function resolvePublicAddresses(
  hostname: string,
): Promise<PublicAddress[]> {
  if (isIP(hostname)) {
    if (!isPublicAddress(hostname))
      throw new Error("Website resolved to a non-public address.");
    return [{ address: hostname, family: isIP(hostname) as 4 | 6 }];
  }
  const records = await lookup(hostname, { all: true, verbatim: true });
  if (
    !records.length ||
    records.some((record) => !isPublicAddress(record.address))
  )
    throw new Error("Website resolved to a non-public address.");
  return records.map((record) => ({
    address: record.address,
    family: record.family as 4 | 6,
  }));
}

export function requestPinned(
  url: URL,
  addresses: PublicAddress[],
  timeoutMs = REQUEST_TIMEOUT_MS,
  byteLimit = MAX_BYTES,
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}> {
  return new Promise((resolve, reject) => {
    const transport =
      url.protocol === "https:"
        ? httpsRequest
        : url.protocol === "http:"
          ? httpRequest
          : null;
    if (!transport)
      return reject(new Error("Only HTTP and HTTPS are supported."));
    const chosen = addresses[0];
    let bytes = 0;
    const chunks: Buffer[] = [];
    const request = transport(
      url,
      {
        agent: false,
        method: "GET",
        headers: {
          accept: "text/html,text/plain;q=0.9",
          "accept-encoding": "identity",
          "user-agent": "SlowlaneBrandRefresh/1.0",
        },
        servername:
          url.protocol === "https:" && !isIP(url.hostname)
            ? url.hostname
            : undefined,
        lookup: (_hostname, options, callback) => {
          if (
            typeof options === "object" &&
            options !== null &&
            "all" in options &&
            options.all
          ) {
            callback(null, [
              { address: chosen.address, family: chosen.family },
            ]);
          } else {
            callback(null, chosen.address, chosen.family);
          }
        },
      },
      (response) => {
        response.on("data", (chunk: Buffer | string) => {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          bytes += buffer.length;
          if (bytes > byteLimit) {
            request.destroy(
              new Error("Website response exceeded the size limit."),
            );
            return;
          }
          chunks.push(buffer);
        });
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
        response.on("error", reject);
      },
    );
    const hardDeadline = setTimeout(
      () => request.destroy(new Error("Website request timed out.")),
      timeoutMs,
    );
    request.setTimeout(timeoutMs, () =>
      request.destroy(new Error("Website request timed out.")),
    );
    request.once("close", () => clearTimeout(hardDeadline));
    request.on("error", reject);
    request.end();
  });
}

function withinDeadline<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function safeFetch(
  url: URL,
  dependencies: Required<Pick<FetchDependencies, "resolve" | "request">>,
  startedAt: number,
): Promise<SafeFetchResult> {
  let current = url;
  for (let redirect = 0; redirect <= REDIRECT_LIMIT; redirect++) {
    if (Date.now() - startedAt > TOTAL_TIMEOUT_MS)
      throw new Error("Website extraction timed out.");
    if (current.protocol !== "https:" && current.protocol !== "http:")
      throw new Error("Only HTTP and HTTPS are supported.");
    const port = current.port
      ? Number(current.port)
      : current.protocol === "https:"
        ? 443
        : 80;
    if (![80, 443].includes(port) || current.username || current.password)
      throw new Error("Website URL uses a disallowed port or credentials.");
    const remaining = TOTAL_TIMEOUT_MS - (Date.now() - startedAt);
    const addresses = await withinDeadline(
      dependencies.resolve(current.hostname),
      Math.min(5_000, remaining),
      "Website DNS lookup timed out.",
    );
    if (Date.now() - startedAt >= TOTAL_TIMEOUT_MS)
      throw new Error("Website extraction timed out.");
    if (
      !addresses.length ||
      addresses.some(({ address }) => !isPublicAddress(address))
    )
      throw new Error("Website resolved to a non-public address.");
    const requestBudget = Math.min(
      REQUEST_TIMEOUT_MS,
      TOTAL_TIMEOUT_MS - (Date.now() - startedAt),
    );
    const response = await withinDeadline(
      dependencies.request(current, addresses, requestBudget, MAX_BYTES),
      requestBudget,
      "Website request timed out.",
    );
    // Keep the size invariant at the extractor boundary as well as in the
    // concrete streaming transport, so alternate adapters cannot bypass it.
    if (response.body.byteLength > MAX_BYTES)
      throw new Error("Website response exceeded the size limit.");
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (redirect === REDIRECT_LIMIT)
        throw new Error("Website redirected too many times.");
      const location = response.headers.location;
      if (typeof location !== "string")
        throw new Error("Website redirect did not include a location.");
      const next = new URL(location, current);
      if (current.protocol === "https:" && next.protocol !== "https:")
        throw new Error("HTTPS downgrade redirects are blocked.");
      current = next;
      continue;
    }
    if (response.status < 200 || response.status >= 300)
      throw new Error(`Website returned HTTP ${response.status}.`);
    const contentType = String(
      response.headers["content-type"] ?? "",
    ).toLowerCase();
    if (
      !contentType.includes("text/html") &&
      !contentType.includes("text/plain")
    )
      throw new Error("Website did not return HTML or plain text.");
    const encoding = String(
      response.headers["content-encoding"] ?? "identity",
    ).toLowerCase();
    if (encoding !== "identity")
      throw new Error("Compressed website responses are not supported.");
    let body: string;
    try {
      body = new TextDecoder("utf-8", { fatal: true }).decode(response.body);
    } catch {
      throw new Error("Website response contains invalid UTF-8.");
    }
    if (Buffer.byteLength(body, "utf8") > MAX_BYTES)
      throw new Error("Decoded website response exceeded the size limit.");
    return {
      finalUrl: current.toString(),
      contentType,
      body,
    };
  }
  throw new Error("Website redirect handling failed.");
}

function decodeEntities(value: string): string {
  return value.replace(
    /&(?:amp|lt|gt|quot|apos|nbsp);|&#\d{1,7};|&#x[\da-f]{1,6};/giu,
    (entity) => {
      const named: Record<string, string> = {
        "&amp;": "&",
        "&lt;": "<",
        "&gt;": ">",
        "&quot;": '"',
        "&apos;": "'",
        "&nbsp;": " ",
      };
      const lower = entity.toLowerCase();
      if (named[lower]) return named[lower];
      const code = lower.startsWith("&#x")
        ? Number.parseInt(lower.slice(3, -1), 16)
        : Number.parseInt(lower.slice(2, -1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    },
  );
}

function extractMetadata(html: string): { title: string; description: string } {
  const titleOpen = /<title\b[^<>]*>/iu.exec(html);
  let titleRaw = "";
  if (titleOpen) {
    const titleBodyStart = titleOpen.index + titleOpen[0].length;
    const titleClose = /<\/title\s*>/giu;
    titleClose.lastIndex = titleBodyStart;
    const close = titleClose.exec(html);
    if (close) titleRaw = html.slice(titleBodyStart, close.index);
  }
  const title = decodeEntities(titleRaw.replace(/<[^<>]*>/gu, " "))
    .replace(/\s+/gu, " ")
    .trim();
  let description = "";
  const metaTags = html.matchAll(/<meta\b[^<>]*>/giu);
  for (const [tag] of metaTags) {
    const key = tag.match(/\bname\s*=\s*(["'])(.*?)\1/iu)?.[2]?.toLowerCase();
    const property = tag
      .match(/\bproperty\s*=\s*(["'])(.*?)\1/iu)?.[2]
      ?.toLowerCase();
    if (key === "description" || property === "og:description") {
      description = decodeEntities(
        tag.match(/\bcontent\s*=\s*(["'])(.*?)\1/iu)?.[2] ?? "",
      )
        .replace(/\s+/gu, " ")
        .trim();
      if (description) break;
    }
  }
  return {
    title: title.slice(0, 200),
    description: description.slice(0, 4000),
  };
}

export function createSafeWebsiteExtractor(
  dependencies: FetchDependencies = {},
) {
  const resolve = dependencies.resolve ?? resolvePublicAddresses;
  const request = dependencies.request ?? requestPinned;
  const now = dependencies.now ?? (() => new Date());
  return {
    adapterVersion: WEBSITE_EXTRACTOR_VERSION,
    async extract(website: string): Promise<WebsiteExtraction> {
      const safeWebsite = new URL(validateWebsite(website));
      const startedAt = Date.now();
      const fetched = await safeFetch(
        safeWebsite,
        { resolve, request },
        startedAt,
      );
      const retrievedAt = now().toISOString();
      const metadata = extractMetadata(fetched.body);
      const suggestions: WebsiteSuggestion[] = [];
      if (metadata.title)
        suggestions.push({
          id: crypto.randomUUID(),
          field: "name",
          value: metadata.title,
          sourceUrl: fetched.finalUrl,
          retrievedAt,
        });
      if (metadata.description)
        suggestions.push({
          id: crypto.randomUUID(),
          field: "whatYouDo",
          value: metadata.description,
          sourceUrl: fetched.finalUrl,
          retrievedAt,
        });
      return {
        adapterVersion: WEBSITE_EXTRACTOR_VERSION,
        sourceUrl: fetched.finalUrl,
        retrievedAt,
        suggestions,
      };
    },
  };
}
