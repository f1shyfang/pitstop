import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

export const fixtureR2BrowserArgs = [
  "--no-proxy-server",
  "--host-resolver-rules=MAP *.r2.cloudflarestorage.com ~NOTFOUND",
];

/** Intercept the actual redirected storage request, never the application API. */
export async function installFixtureR2Browser({
  context,
  page,
  producer,
  origin,
}) {
  const hostname = producer.media.browserInterceptHost;
  const filepath = producer.filepath;
  const byteSize = producer.media.byteSize;
  const checksum = producer.media.checksumSha256;
  const expectedPath = `/slowlane-verify-fixture/${producer.media.objectKey}`;
  if (
    hostname !== `${"0".repeat(32)}.r2.cloudflarestorage.com` ||
    !Number.isSafeInteger(byteSize) ||
    byteSize < 1 ||
    byteSize > 50 * 1024 * 1024 ||
    !/^[a-f0-9]{64}$/.test(checksum)
  )
    throw Error("Invalid owned browser R2 fixture.");
  const client = await context.newCDPSession(page);
  const records = [];
  const redirects = [];
  client.on("Network.requestWillBeSent", (event) => {
    if (!event.redirectResponse) return;
    const from = new URL(event.redirectResponse.url);
    const to = new URL(event.request.url);
    if (from.origin !== origin || to.hostname !== hostname) return;
    const headers = Object.fromEntries(
      Object.entries(event.redirectResponse.headers).map(([name, value]) => [
        name.toLowerCase(),
        value,
      ]),
    );
    let location;
    try {
      location = new URL(headers.location);
    } catch {
      location = null;
    }
    redirects.push({
      fromPath: from.pathname,
      status: event.redirectResponse.status,
      cacheControl: headers["cache-control"],
      vary: headers.vary,
      locationHostname: location?.hostname ?? null,
      locationPath: location?.pathname ?? null,
      targetHostname: to.hostname,
      targetPath: to.pathname,
    });
  });
  client.on("Fetch.requestPaused", async (event) => {
    const url = new URL(event.request.url);
    const record = {
      method: event.request.method,
      hostname: url.hostname,
      path: url.pathname,
      redirected: Boolean(event.redirectedRequestId),
      disposition: "blocked",
    };
    records.push(record);
    try {
      if (
        url.protocol !== "https:" ||
        url.hostname !== hostname ||
        decodeURIComponent(url.pathname) !== expectedPath ||
        !["GET", "HEAD"].includes(event.request.method)
      )
        throw Error("Unowned browser storage request.");
      const bytes = await readFile(filepath);
      if (
        bytes.length !== byteSize ||
        createHash("sha256").update(bytes).digest("hex") !== checksum
      )
        throw Error("Browser fixture immutable bytes changed.");
      const requestHeaders = Object.fromEntries(
        Object.entries(event.request.headers).map(([name, value]) => [
          name.toLowerCase(),
          value,
        ]),
      );
      let body = bytes;
      let responseCode = 200;
      const headers = {
        "content-type": "video/mp4",
        "content-length": String(bytes.length),
        "accept-ranges": "bytes",
        "access-control-allow-origin": origin,
        "cache-control": "no-store",
      };
      if (requestHeaders.range) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(requestHeaders.range);
        if (!match) throw Error("Invalid browser storage range.");
        const start = Number(match[1]);
        const end = Math.min(
          Number(match[2] || bytes.length - 1),
          bytes.length - 1,
        );
        if (!Number.isSafeInteger(start) || start < 0 || end < start)
          throw Error("Invalid browser storage range boundary.");
        body = bytes.subarray(start, end + 1);
        responseCode = 206;
        headers["content-range"] = `bytes ${start}-${end}/${bytes.length}`;
        headers["content-length"] = String(body.length);
      }
      await client.send("Fetch.fulfillRequest", {
        requestId: event.requestId,
        responseCode,
        responseHeaders: Object.entries(headers).map(([name, value]) => ({
          name,
          value,
        })),
        body: event.request.method === "HEAD" ? "" : body.toString("base64"),
      });
      record.disposition = "fulfilled_owned_bytes";
      record.responseCode = responseCode;
      record.bytes = event.request.method === "HEAD" ? 0 : body.length;
    } catch {
      await client
        .send("Fetch.failRequest", {
          requestId: event.requestId,
          errorReason: "BlockedByClient",
        })
        .catch(() => {});
    }
  });
  await client.send("Network.enable");
  await client.send("Fetch.enable", {
    patterns: [
      {
        urlPattern: "https://*.r2.cloudflarestorage.com/*",
        requestStage: "Request",
      },
    ],
  });
  return { records, redirects, client };
}
