import https from "node:https";
import { syncBuiltinESMExports } from "node:module";

// If the isolated SDK alias is absent or wrong, fail before contacting R2.
// Clerk and loopback application traffic keep their original transports.
const originalRequest = https.request;
https.request = function (input, ...rest) {
  const hostname =
    input instanceof URL || typeof input === "string"
      ? new URL(input).hostname
      : input?.hostname || input?.host || "";
  if (String(hostname).split(":")[0].endsWith(".r2.cloudflarestorage.com"))
    throw Error("Live R2 traffic is forbidden in the isolated producer proof.");
  return originalRequest.call(this, input, ...rest);
};
syncBuiltinESMExports();
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname.endsWith(".r2.cloudflarestorage.com"))
    throw Error("Live R2 fetch is forbidden in the isolated producer proof.");
  return originalFetch(input, init);
};
