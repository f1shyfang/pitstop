import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export interface NativeDatabaseIdentity {
  directory: string;
  version: string;
  database: string;
  role: string;
  address: string;
  port: number;
  oid: string;
}

const fields = [
  "directory",
  "version",
  "database",
  "role",
  "address",
  "port",
  "oid",
] as const;

/** An operator-created manifest pins the disposable server and database, not credentials. */
export function nativeAllocationForUrl(
  databaseUrl: string,
  manifestPath = process.env.NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST,
): NativeDatabaseIdentity | undefined {
  if (!manifestPath) return undefined;
  const target = new URL(databaseUrl);
  assert(
    ["postgres:", "postgresql:"].includes(target.protocol) &&
      target.hostname === "127.0.0.1" &&
      /^\/test_[a-z0-9_]+$/i.test(target.pathname) &&
      /^\d+$/.test(target.port) &&
      !target.search &&
      !target.hash,
    "native allocation requires an explicit loopback test_ database URL",
  );
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.version, 1, "unsupported native allocation manifest");
  assert(Array.isArray(manifest.allocations), "missing native allocations");
  for (const allocation of manifest.allocations) {
    assert.deepEqual(Object.keys(allocation).sort(), [...fields].sort());
    for (const key of fields.filter((field) => field !== "port"))
      assert.equal(typeof allocation[key], "string", `invalid ${key}`);
    assert(
      Number.isInteger(allocation.port) &&
        allocation.port > 0 &&
        allocation.port <= 65535,
      "invalid allocation port",
    );
    assert.equal(allocation.address, "127.0.0.1");
    assert(/^test_[a-z0-9_]+$/i.test(allocation.database));
    assert(/^\d+$/.test(allocation.version));
    assert(/^\d+$/.test(allocation.oid));
    assert(allocation.directory.startsWith("/"));
    assert(allocation.role.length > 0);
  }
  const matches = manifest.allocations.filter(
    (allocation: NativeDatabaseIdentity) =>
      allocation.database === target.pathname.slice(1) &&
      allocation.role === decodeURIComponent(target.username) &&
      allocation.address === target.hostname &&
      allocation.port === Number(target.port),
  );
  assert.equal(
    matches.length,
    1,
    "URL must match exactly one native allocation",
  );
  return matches[0] as NativeDatabaseIdentity;
}

export function assertNativeDatabaseIdentity(
  allocation: NativeDatabaseIdentity,
  actual: NativeDatabaseIdentity,
) {
  assert.deepEqual(actual, allocation, "native database identity changed");
}
