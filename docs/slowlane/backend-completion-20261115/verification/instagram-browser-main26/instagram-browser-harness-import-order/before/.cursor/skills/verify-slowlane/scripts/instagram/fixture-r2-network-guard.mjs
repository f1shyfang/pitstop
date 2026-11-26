import { fixtureR2PresignedPut } from "./fixture-r2-transport.mjs";
import https from "node:https";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

// If the isolated SDK alias is absent or wrong, fail before contacting R2.
// Clerk and loopback application traffic keep their original transports.
const originalRequest = https.request;
const blocked = (transport, hostname) => {
  if (process.env.VERIFY_R2_OBJECTS_PATH)
    appendFileSync(
      `${process.env.VERIFY_R2_OBJECTS_PATH}.blocked.jsonl`,
      `${JSON.stringify({ transport, hostname })}\n`,
    );
};
https.request = function (input, ...rest) {
  const hostname =
    input instanceof URL || typeof input === "string"
      ? new URL(input).hostname
      : input?.hostname || input?.host || "";
  if (String(hostname).split(":")[0].endsWith(".r2.cloudflarestorage.com")) {
    blocked("https", hostname);
    throw Error("Live R2 traffic is forbidden in the isolated producer proof.");
  }
  return originalRequest.call(this, input, ...rest);
};
syncBuiltinESMExports();
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname.endsWith(".r2.cloudflarestorage.com")) {
    if (!(input instanceof Request) && init?.method === "PUT") {
      return fixtureR2PresignedPut(input, init).catch((error) => {
        blocked("fetch", url.hostname);
        throw error;
      });
    }
    blocked("fetch", url.hostname);
    throw Error("Live R2 fetch is forbidden in the isolated producer proof.");
  }
  return originalFetch(input, init);
};
