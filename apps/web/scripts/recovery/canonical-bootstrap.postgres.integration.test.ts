import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BOOTSTRAP_FIXTURE_TARGET,
  runCanonicalBootstrapFaultTrial,
  runCanonicalBootstrapFixture,
} from "./canonical-bootstrap-fixture";
import type { PostgresJsFactory } from "./canonical-driver";

const enabled =
  process.env.SLOWLANE_METADATA_BOOTSTRAP_FIXTURE_ENABLE ===
  "execute-on-fresh-root-grant";
const faultTrialsEnabled =
  process.env.SLOWLANE_METADATA_BOOTSTRAP_FAULT_TRIAL_ENABLE ===
  "execute-on-fresh-root-trial-grant";

it("the native guard rejects external egress and restores exact descriptors", async () => {
  const patchedTargets: Array<[object, PropertyKey]> = [
    [net.Socket.prototype, "connect"],
    [net, "connect"],
    [tls, "connect"],
    [dns, "lookup"],
    [http, "request"],
    [https, "request"],
    [globalThis, "fetch"],
  ];
  const originals = patchedTargets.map(([target, key]) =>
    Object.getOwnPropertyDescriptor(target, key),
  );
  await withLocalTargetSocketGuard(async () => {
    expect(isAllowedTargetSocket([{ host: "127.0.0.1", port: 55432 }])).toBe(
      true,
    );
    expect(isAllowedTargetSocket([{ host: "203.0.113.8", port: 55432 }])).toBe(
      false,
    );
    expect(() => net.connect({ host: "203.0.113.8", port: 443 })).toThrow(
      /rejected a non-target connection/,
    );
    expect(() =>
      new net.Socket().connect({ host: "203.0.113.8", port: 443 }),
    ).toThrow(/rejected a non-target connection/);
    expect(() => tls.connect({ host: "127.0.0.1", port: 55432 })).toThrow(
      /rejects TLS/,
    );
    expect(() => dns.lookup("example.com", () => undefined)).toThrow(
      /rejects DNS/,
    );
    expect(() => http.request("https://example.com")).toThrow(/rejects HTTP/);
    expect(() => https.request("https://example.com")).toThrow(/rejects HTTPS/);
    if (typeof globalThis.fetch === "function") {
      expect(() => globalThis.fetch("https://example.com")).toThrow(
        /rejects fetch/,
      );
    }
  });
  for (const [index, [target, key]] of patchedTargets.entries()) {
    expect(Object.getOwnPropertyDescriptor(target, key)).toEqual(
      originals[index],
    );
  }
});

type AnyFunction = (...args: unknown[]) => unknown;

function replaceFunction(
  target: object,
  key: PropertyKey,
  wrap: (original: AnyFunction) => AnyFunction,
): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor || typeof descriptor.value !== "function") {
    throw new Error(`network guard cannot inspect ${String(key)}`);
  }
  Object.defineProperty(target, key, {
    ...descriptor,
    value: wrap(descriptor.value as AnyFunction),
  });
  return () => Object.defineProperty(target, key, descriptor);
}

function isAllowedTargetSocket(args: unknown[]): boolean {
  const first = args[0];
  let port: unknown;
  let host: unknown;
  let path: unknown;
  if (typeof first === "number") {
    port = first;
    const second = args[1];
    if (typeof second === "string") host = second;
    else if (second && typeof second === "object") {
      host = (second as Record<string, unknown>).host;
      path = (second as Record<string, unknown>).path;
    }
  } else if (first && typeof first === "object") {
    const options = first as Record<string, unknown>;
    port = options.port;
    host = options.host;
    path = options.path;
  }
  return port === 55432 && host === "127.0.0.1" && path === undefined;
}

async function withLocalTargetSocketGuard<T>(
  operation: () => Promise<T>,
): Promise<T> {
  const restore: Array<() => void> = [];
  try {
    const guardSocket = (original: AnyFunction): AnyFunction =>
      function (this: unknown, ...args) {
        if (!isAllowedTargetSocket(args)) {
          throw new Error(
            "Stage B native socket guard rejected a non-target connection",
          );
        }
        return Reflect.apply(original, this, args);
      };
    restore.push(replaceFunction(net.Socket.prototype, "connect", guardSocket));
    restore.push(replaceFunction(net, "connect", guardSocket));
    restore.push(
      replaceFunction(tls, "connect", () => () => {
        throw new Error("Stage B native socket guard rejects TLS connections");
      }),
    );
    restore.push(
      replaceFunction(dns, "lookup", () => () => {
        throw new Error("Stage B native socket guard rejects DNS lookups");
      }),
    );
    restore.push(
      replaceFunction(http, "request", () => () => {
        throw new Error("Stage B native socket guard rejects HTTP requests");
      }),
    );
    restore.push(
      replaceFunction(https, "request", () => () => {
        throw new Error("Stage B native socket guard rejects HTTPS requests");
      }),
    );
    if (typeof globalThis.fetch === "function") {
      restore.push(
        replaceFunction(globalThis, "fetch", () => () => {
          throw new Error("Stage B native socket guard rejects fetch");
        }),
      );
    }
    return await operation();
  } finally {
    for (const undo of restore.reverse()) undo();
  }
}

describe.skipIf(!enabled)(
  "canonical bootstrap fixture native PostgreSQL observation",
  () => {
    it("runs only against a separately root-granted fresh target", async () => {
      const runId = process.env.SLOWLANE_METADATA_BOOTSTRAP_FIXTURE_RUN_ID;
      const connectionString =
        process.env.SLOWLANE_METADATA_BOOTSTRAP_FIXTURE_DATABASE_URL;
      if (!runId || !connectionString) {
        throw new Error(
          "explicit Stage B run ID and dedicated local target URL are required",
        );
      }
      const target = new URL(connectionString);
      const host = target.hostname.replace(/^\[|\]$/g, "").toLowerCase();
      const database = decodeURIComponent(target.pathname.replace(/^\//, ""));
      const role = decodeURIComponent(target.username);
      if (
        !["127.0.0.1", "::1"].includes(host) ||
        target.port !== String(BOOTSTRAP_FIXTURE_TARGET.clientPort) ||
        database !== BOOTSTRAP_FIXTURE_TARGET.databaseName ||
        role !== BOOTSTRAP_FIXTURE_TARGET.role ||
        target.search !== "" ||
        target.hash !== ""
      )
        throw new Error(
          "native fixture URL is outside the fixed explicit loopback target",
        );

      const result = await withLocalTargetSocketGuard(async () => {
        // postgres-js is imported only after the explicit native gate and URL checks.
        const postgresModule = await import("postgres");
        const factory = postgresModule.default as unknown as PostgresJsFactory;
        return runCanonicalBootstrapFixture({
          repoRoot: fileURLToPath(new URL("../../../../", import.meta.url)),
          webRoot: fileURLToPath(new URL("../../", import.meta.url)),
          runId,
          connectionString,
          factory,
        });
      });
      expect(result.outcome).toBe("observed-unreviewed");
      expect(result.completedDdlStatements).toBeGreaterThan(0);
      expect(result.completedControls).toBe(6);
    }, 220_000);
  },
);

describe.skipIf(!faultTrialsEnabled)(
  "canonical bootstrap fixed transport-fault trial",
  () => {
    it("runs only the distinct fixed kind bound by a fresh root trial grant", async () => {
      if (enabled)
        throw new Error(
          "positive and fault-trial native gates cannot be enabled together",
        );
      const runId = process.env.SLOWLANE_METADATA_BOOTSTRAP_FAULT_TRIAL_RUN_ID;
      const connectionString =
        process.env.SLOWLANE_METADATA_BOOTSTRAP_FAULT_TRIAL_DATABASE_URL;
      if (!runId || !connectionString)
        throw new Error(
          "explicit Stage B run ID and dedicated local trial URL are required",
        );
      const target = new URL(connectionString);
      const host = target.hostname.replace(/^\[|\]$/g, "").toLowerCase();
      const database = decodeURIComponent(target.pathname.replace(/^\//, ""));
      const role = decodeURIComponent(target.username);
      if (
        host !== "127.0.0.1" ||
        target.port !== String(BOOTSTRAP_FIXTURE_TARGET.clientPort) ||
        database !== BOOTSTRAP_FIXTURE_TARGET.databaseName ||
        role !== BOOTSTRAP_FIXTURE_TARGET.role ||
        target.search !== "" ||
        target.hash !== ""
      )
        throw new Error(
          "fault-trial URL is outside the fixed explicit loopback target",
        );
      const result = await withLocalTargetSocketGuard(async () => {
        // Import only after the separate trial gate and fixed URL validation.
        const postgresModule = await import("postgres");
        const factory = postgresModule.default as unknown as PostgresJsFactory;
        return runCanonicalBootstrapFaultTrial({
          repoRoot: fileURLToPath(new URL("../../../../", import.meta.url)),
          webRoot: fileURLToPath(new URL("../../", import.meta.url)),
          runId,
          connectionString,
          factory,
        });
      });
      expect(result.outcome).toBe("HOLD");
      expect(result.expectedPredicatePassed).toBe(true);
      expect(result.ddlAcknowledgements).toBe(8);
      expect(result.sessionDiscard.acknowledged).toBe(true);
      if (result.trialKind === "postgres-statement-timeout") {
        expect(result.outerRollbackAcknowledged).toBe(true);
        expect(result.afterRollbackCaptured).toBe(true);
      } else if (result.trialKind === "controller-deadline-cancel") {
        expect(result.outerRollbackAcknowledged).toBe(true);
        expect(result.afterRollbackCaptured).toBe(false);
      } else {
        expect(result.outerRollbackAcknowledged).toBe(false);
        expect(result.afterRollbackCaptured).toBe(false);
      }
    }, 220_000);
  },
);
