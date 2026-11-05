import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { open, unlink } from "node:fs/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const ALLOWED_HOSTS = new Set([
  "archive.ubuntu.com",
  "security.ubuntu.com",
  "ports.ubuntu.com",
]);
const MAX_PACKAGES = 256;
const MAX_PACKAGE_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;
const DIAGNOSTIC_STAGES = new Set([
  "validate-arguments",
  "resolve-uris",
  "parse-uris",
  "read-signed-metadata",
  "match-signed-metadata",
  "fetch-verify-stage",
]);

function stageError(code) {
  const error = new Error("Pinned apt package staging failed.");
  error.stageCode = code;
  return error;
}

export function diagnosticRecord(progress, code) {
  const record = {
    phase: "apt-package-staging-failed",
    stage: DIAGNOSTIC_STAGES.has(progress.stage)
      ? progress.stage
      : "validate-arguments",
    code,
  };
  if (Number.isSafeInteger(progress.itemIndex))
    record.itemIndex = progress.itemIndex;
  if (Number.isSafeInteger(progress.itemCount))
    record.itemCount = progress.itemCount;
  return record;
}

function decodeDestination(value) {
  let decoded;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    throw stageError("invalid-package-destination");
  }
  if (
    decoded.includes("/") ||
    decoded.includes("\\") ||
    !/^[A-Za-z0-9_.+~:-]+\.deb$/.test(decoded)
  )
    throw stageError("invalid-package-destination");
  return decoded;
}

function parseDebFilename(value) {
  const decoded = decodeDestination(value);
  const match = decoded.match(/^(.+)_([^_]+)_([A-Za-z0-9-]+)\.deb$/);
  if (!match) throw stageError("invalid-debian-package-filename");
  return { packageName: match[1], version: match[2], architecture: match[3] };
}

export function parsePrintUris(text) {
  const result = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = line.match(
      /^'([^']+)'\s+(\S+)\s+(\d+)\s+[A-Za-z0-9_-]+:[a-f0-9]{32,128}\s*$/i,
    );
    if (!match) throw stageError("unexpected-apt-print-uris-output");
    const [, uri, destination, sizeText] = match;
    decodeDestination(destination);
    const size = Number(sizeText);
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_PACKAGE_BYTES)
      throw stageError("invalid-apt-artifact-metadata");
    result.push({ uri, destination, size });
  }
  if (result.length === 0 || result.length > MAX_PACKAGES)
    throw stageError("invalid-apt-package-closure-size");
  if (
    new Set(result.map(({ destination }) => destination)).size !== result.length
  )
    throw stageError("duplicate-apt-package-destination");
  const totalBytes = result.reduce((sum, item) => sum + item.size, 0);
  if (totalBytes > MAX_TOTAL_BYTES)
    throw stageError("apt-package-closure-too-large");
  return result;
}

export function normalizePackageUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw stageError("invalid-apt-package-url");
  }
  if (url.protocol !== "https:")
    throw stageError("apt-package-url-scheme-not-https");
  if (!ALLOWED_HOSTS.has(url.hostname))
    throw stageError("apt-package-url-host-not-allowlisted");
  if (url.port !== "") throw stageError("apt-package-url-port-not-allowed");
  if (url.username || url.password)
    throw stageError("apt-package-url-userinfo-present");
  if (url.search) throw stageError("apt-package-url-query-present");
  if (url.hash) throw stageError("apt-package-url-fragment-present");
  const poolPrefix = "/ubuntu/pool/";
  if (!url.pathname.startsWith(poolPrefix))
    throw stageError("apt-package-url-pool-prefix-not-approved");
  if (/%(?!2b|3a|7e)/i.test(url.pathname)) {
    const escapeHex = [...url.pathname.matchAll(/%([a-f0-9]{2})/gi)]
      .map((match) => match[1].toLowerCase())
      .find((value) => !["2b", "3a", "7e"].includes(value));
    throw stageError(
      escapeHex
        ? `apt-package-url-percent-escape-${escapeHex}`
        : "apt-package-url-invalid-percent-escape",
    );
  }
  // The Vercel guest egress path stalls on Ubuntu's encoded plus in one .deb URL.
  // A literal plus is equivalent in a URL path; epoch and tilde escapes stay intact.
  url.pathname = url.pathname.replace(/%2b/gi, "+");
  return url;
}

export function preflightPackageUris(text) {
  const items = parsePrintUris(text);
  return items.map((item, index) => {
    try {
      return { ...item, url: normalizePackageUrl(item.uri) };
    } catch (error) {
      error.itemIndex = index + 1;
      error.itemCount = items.length;
      throw error;
    }
  });
}

export function parseAptStanzas(text) {
  return text
    .split(/\r?\n\r?\n/)
    .map((block) => {
      const stanza = {};
      for (const line of block.split(/\r?\n/)) {
        if (/^\s/.test(line)) continue;
        const separator = line.indexOf(":");
        if (separator > 0)
          stanza[line.slice(0, separator)] = line.slice(separator + 1).trim();
      }
      return stanza;
    })
    .filter((stanza) => Object.keys(stanza).length > 0);
}

export function matchSignedMetadata(uri, destination, size, aptCacheText) {
  const source = new URL(uri);
  const sourcePath = decodeURIComponent(source.pathname);
  const filename = sourcePath.replace(/^.*\//, "");
  const sourceIdentity = parseDebFilename(filename);
  const destinationIdentity = parseDebFilename(destination);
  if (
    sourceIdentity.packageName !== destinationIdentity.packageName ||
    sourceIdentity.architecture !== destinationIdentity.architecture
  )
    throw stageError("apt-uri-cache-identity-mismatch");
  const packageName = sourceIdentity.packageName;
  const records = parseAptStanzas(aptCacheText).filter(
    (record) =>
      record.Package === packageName &&
      record.Architecture === sourceIdentity.architecture &&
      record.Filename === sourcePath.replace(/^\/ubuntu\//, ""),
  );
  if (records.length !== 1)
    throw stageError("signed-apt-metadata-missing-or-ambiguous");
  const [record] = records;
  if (typeof record.Version !== "string" || record.Version.length === 0)
    throw stageError("signed-apt-version-invalid");
  const archiveVersion = record.Version.replace(/^\d+:/, "");
  if (
    ![record.Version, archiveVersion].includes(sourceIdentity.version) ||
    ![record.Version, archiveVersion].includes(destinationIdentity.version)
  )
    throw stageError("apt-uri-cache-version-mismatch");
  if (
    Number(record.Size) !== size ||
    !/^[a-f0-9]{64}$/i.test(record.SHA256 ?? "")
  )
    throw stageError("signed-apt-size-or-sha256-invalid");
  return { sha256: record.SHA256.toLowerCase(), size };
}

export async function fetchVerifiedArtifact({
  item,
  metadata,
  fetchImpl = fetch,
  cacheDirectory = "/var/cache/apt/archives",
}) {
  const url = normalizePackageUrl(item.uri);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const path = `${cacheDirectory}/${item.destination}`;
  let handle;
  let created = false;
  let operation = "network";
  try {
    let response;
    try {
      response = await fetchImpl(url, {
        redirect: "error",
        signal: controller.signal,
      });
    } catch {
      throw stageError("apt-package-fetch-network-failed");
    }
    if (!response.ok || !response.body)
      throw stageError("apt-package-fetch-http-failed");
    const declaredLength = response.headers.get("content-length");
    if (declaredLength && Number(declaredLength) !== metadata.size)
      throw stageError("apt-package-content-length-mismatch");
    operation = "cache";
    try {
      handle = await open(path, "wx", 0o600);
    } catch {
      throw stageError("apt-package-cache-file-create-failed");
    }
    created = true;
    const hash = createHash("sha256");
    let received = 0;
    const chunks = [];
    operation = "body";
    for await (const chunk of response.body) {
      received += chunk.byteLength;
      if (received > metadata.size || received > MAX_PACKAGE_BYTES)
        throw stageError("apt-package-size-limit-exceeded");
      hash.update(chunk);
      chunks.push(Buffer.from(chunk));
    }
    const digest = hash.digest("hex");
    if (received !== metadata.size || digest !== metadata.sha256)
      throw stageError("apt-package-sha256-or-size-mismatch");
    operation = "cache";
    await handle.writeFile(Buffer.concat(chunks, received));
    await handle.close();
    handle = undefined;
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    if (created) await unlink(path).catch(() => {});
    throw error?.stageCode
      ? error
      : stageError(
          operation === "body"
            ? "apt-package-fetch-body-failed"
            : "apt-package-cache-io-failed",
        );
  } finally {
    clearTimeout(timer);
  }
}

const progress = { stage: "validate-arguments" };
let preflightOnly = false;

async function main() {
  const args = process.argv.slice(2);
  preflightOnly = args[0] === "--preflight-only";
  const packages = preflightOnly ? args.slice(1) : args;
  if (
    packages.length !== 6 ||
    packages.some((value) => !/^[a-z0-9+.-]+=[A-Za-z0-9.+:~_-]+$/.test(value))
  )
    throw stageError("exact-pinned-decoder-package-list-required");
  progress.stage = "resolve-uris";
  let uriOutput;
  try {
    ({ stdout: uriOutput } = await execFileAsync(
      "apt-get",
      [
        "-qq",
        "--print-uris",
        "--yes",
        "--no-install-recommends",
        "install",
        ...packages,
      ],
      { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 },
    ));
  } catch {
    throw stageError("apt-get-print-uris-command-failed");
  }
  progress.stage = "parse-uris";
  const items = preflightPackageUris(uriOutput);
  progress.itemCount = items.length;
  if (preflightOnly) {
    console.log(
      JSON.stringify({
        phase: "apt-uri-preflight",
        result: "allowed",
        itemCount: items.length,
      }),
    );
    return;
  }
  for (const [index, item] of items.entries()) {
    progress.stage = "read-signed-metadata";
    progress.itemIndex = index + 1;
    let metadataText;
    try {
      ({ stdout: metadataText } = await execFileAsync(
        "apt-cache",
        ["show", parseDebFilename(item.destination).packageName],
        { timeout: 5_000, maxBuffer: 2 * 1024 * 1024 },
      ));
    } catch {
      throw stageError("apt-cache-show-command-failed");
    }
    progress.stage = "match-signed-metadata";
    const metadata = matchSignedMetadata(
      item.uri,
      item.destination,
      item.size,
      metadataText,
    );
    progress.stage = "fetch-verify-stage";
    await fetchVerifiedArtifact({
      item: { ...item, uri: item.url.href },
      metadata,
    });
  }
}

if (
  process.argv[1] &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href
) {
  main().catch((error) => {
    console.error(
      JSON.stringify({
        ...diagnosticRecord(
          {
            ...progress,
            itemIndex: error.itemIndex ?? progress.itemIndex,
            itemCount: error.itemCount ?? progress.itemCount,
          },
          error.stageCode ?? "unexpected-apt-staging-failure",
        ),
        phase: preflightOnly
          ? "apt-uri-preflight-failed"
          : "apt-package-staging-failed",
      }),
    );
    process.exitCode = 1;
  });
}
