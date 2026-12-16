/** Optional isolated verification process only; no business authority is minted. */

import dns from "node:dns";
import dnsPromises from "node:dns/promises";
import { appendFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { attestControlledInstagram } from "./controlled-instagram-attestation.mjs";
import { controlledMetaResponse } from "./controlled-meta.mjs";

const host = (value) =>
  String(value ?? "")
    .toLowerCase()
    .replace(/:\d+$/, "")
    .replace(/[.]$/, "");
export const isControlledMetaHost = (value) => {
  const h = host(value);
  return (
    h === "facebook.com" ||
    h.endsWith(".facebook.com") ||
    h === "instagram.com" ||
    h.endsWith(".instagram.com")
  );
};
function hostname(input) {
  try {
    return input instanceof URL || typeof input === "string"
      ? new URL(input).hostname
      : (input?.hostname ?? input?.host ?? "");
  } catch {
    return "";
  }
}
const denied = () =>
  new Error(
    "Live or undeclared Meta networking is forbidden in the controlled Instagram proof.",
  );
export function installControlledInstagramNetwork() {
  // Recheck the actual persisted run/PG identity before this process can serve
  // any fixture response. Each Meta fetch repeats the check, never caches it.
  const initial = attestControlledInstagram();
  const log = (
    transport,
    hostname,
    path,
    method,
    disposition,
    entry = initial,
  ) =>
    appendFileSync(
      entry.eventFile,
      JSON.stringify({
        transport,
        hostname: host(hostname),
        path,
        method,
        disposition,
      }) + "\n",
      { mode: 0o600 },
    );
  const originalFetch = globalThis.fetch,
    network = [];
  const guardedFetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!isControlledMetaHost(url.hostname)) return originalFetch(input, init);
    return Promise.resolve().then(() => {
      const entry = attestControlledInstagram(),
        method = (
          init?.method ?? (input instanceof Request ? input.method : "GET")
        ).toUpperCase();
      try {
        const response = controlledMetaResponse(input, init, {
          origin: entry.origin,
        });
        if (!response) throw denied();
        log("fetch", url.hostname, url.pathname, method, "controlled", entry);
        return response;
      } catch {
        log("fetch", url.hostname, url.pathname, method, "blocked", entry);
        throw denied();
      }
    });
  };
  globalThis.fetch = guardedFetch;
  for (const module of [http, https])
    for (const name of ["request", "get"]) {
      const original = module[name];
      const wrapper = function (input, ...args) {
        const names = [
          hostname(input),
          ...args.filter((v) => v && typeof v === "object").map(hostname),
        ];
        const meta = names.find(isControlledMetaHost);
        if (meta) {
          log("http-direct", meta, null, null, "blocked");
          throw denied();
        }
        return original.call(this, input, ...args);
      };
      module[name] = wrapper;
      network.push([module, name, original, wrapper]);
    }
  for (const name of [
    "lookup",
    "resolve",
    "resolve4",
    "resolve6",
    "resolveAny",
    "resolveCname",
    "resolveMx",
    "resolveNs",
    "resolveTxt",
    "resolveSrv",
    "resolvePtr",
    "resolveSoa",
  ]) {
    if (typeof dns[name] === "function") {
      const original = dns[name];
      const wrapper = function (name, ...args) {
        if (isControlledMetaHost(name)) {
          log("dns", name, null, null, "blocked");
          const callback = args.at(-1);
          if (typeof callback === "function") {
            queueMicrotask(() => callback(denied()));
            return;
          }
          throw denied();
        }
        return original.call(this, name, ...args);
      };
      dns[name] = wrapper;
      network.push([dns, name, original, wrapper]);
    }
    if (typeof dnsPromises[name] === "function") {
      const original = dnsPromises[name];
      const wrapper = function (name, ...args) {
        if (isControlledMetaHost(name)) {
          log("dns-promises", name, null, null, "blocked");
          return Promise.reject(denied());
        }
        return original.call(this, name, ...args);
      };
      dnsPromises[name] = wrapper;
      network.push([dnsPromises, name, original, wrapper]);
    }
  }
  syncBuiltinESMExports();
  // Used only by isolated portable tests. The preload retains no restore API.
  return () => {
    if (globalThis.fetch === guardedFetch) globalThis.fetch = originalFetch;
    for (const [module, name, original, wrapper] of network)
      if (module[name] === wrapper) module[name] = original;
    syncBuiltinESMExports();
  };
}
