import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { creativeRecoveryAllocation } from "./creative-recovery-allocation";
import {
  assertNativeDatabaseIdentity,
  type NativeDatabaseIdentity,
  nativeAllocationForUrl,
} from "./native-database-allocation";

const allocation: NativeDatabaseIdentity = {
  directory: "/tmp/owned-native-postgres/data",
  version: "170012",
  database: "test_owned_native",
  role: "owned_role",
  address: "127.0.0.1",
  port: 55491,
  oid: "12345",
};
const url = "postgres://owned_role@127.0.0.1:55491/test_owned_native";
const folders: string[] = [];
function manifest(allocations: unknown = [allocation], version = 1) {
  const folder = mkdtempSync(join(tmpdir(), "native-allocation-test-"));
  folders.push(folder);
  const path = join(folder, "allocation.json");
  writeFileSync(path, JSON.stringify({ version, allocations }));
  return path;
}
afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});

describe("explicit native test database allocation", () => {
  it("accepts the exact loopback URL and server identity without storing credentials", () => {
    const expected = nativeAllocationForUrl(url, manifest());
    expect(expected).toEqual(allocation);
    expect(() =>
      assertNativeDatabaseIdentity(allocation, { ...allocation }),
    ).not.toThrow();
  });

  it("rejects remote, application, query-bearing and implicit-port targets", () => {
    const path = manifest();
    for (const target of [
      "postgres://owned_role@example.com:55491/test_owned_native",
      "postgres://owned_role@127.0.0.1:55491/production",
      `${url}?sslmode=disable`,
      `${url}#fragment`,
      "postgres://owned_role@127.0.0.1/test_owned_native",
      "https://owned_role@127.0.0.1:55491/test_owned_native",
    ])
      expect(() => nativeAllocationForUrl(target, path)).toThrow();
  });

  it("rejects changed URL identity and duplicate allocations", () => {
    for (const changed of [
      { ...allocation, database: "test_another_database" },
      { ...allocation, role: "another_role" },
      { ...allocation, port: 55492 },
    ])
      expect(() => nativeAllocationForUrl(url, manifest([changed]))).toThrow();
    expect(() =>
      nativeAllocationForUrl(url, manifest([allocation, allocation])),
    ).toThrow();
  });

  it("rejects any changed server identity, including a recreated database OID", () => {
    for (const field of Object.keys(allocation) as Array<
      keyof NativeDatabaseIdentity
    >) {
      const changed = {
        ...allocation,
        [field]: field === "port" ? 55492 : "changed",
      };
      expect(() => assertNativeDatabaseIdentity(allocation, changed)).toThrow(
        "native database identity changed",
      );
    }
  });

  it("fails closed on incomplete, malformed and unsupported manifests", () => {
    expect(() => nativeAllocationForUrl(url, manifest([], 2))).toThrow();
    expect(() => nativeAllocationForUrl(url, manifest(null))).toThrow();
    for (const changed of [
      { ...allocation, oid: 12345 },
      { ...allocation, port: "55491" },
      { ...allocation, address: "localhost" },
      { ...allocation, directory: "relative/data" },
      { ...allocation, connectionUrl: url },
    ])
      expect(() => nativeAllocationForUrl(url, manifest([changed]))).toThrow();
  });
});

describe("disposable Creative recovery database", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses a missing, shared or conflicting allocation before opening a connection", () => {
    vi.stubEnv("CREATIVE_RECOVERY_NATIVE_REQUIRED", "true");
    vi.stubEnv("CREATIVE_RECOVERY_TEST_DATABASE_URL", undefined);
    expect(() => creativeRecoveryAllocation()).toThrow("Incomplete");
    vi.stubEnv("CREATIVE_RECOVERY_TEST_DATABASE_URL", url);
    vi.stubEnv("CREATIVE_RECOVERY_TEST_SERVER_ADDRESS", "172.17.0.2");
    vi.stubEnv(
      "CREATIVE_RECOVERY_TEST_POSTMASTER_START",
      "2026-01-01T00:00:00Z",
    );
    vi.stubEnv("NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST", manifest());
    expect(() => creativeRecoveryAllocation()).toThrow("dedicated");
    vi.stubEnv("SLOWLANE_TEST_CREATIVE_C2_ROOT_AUTHORITY", "{}");
    expect(() => creativeRecoveryAllocation()).toThrow("Conflicting");
  });

  it("verifies container identity independently from the mapped host port", async () => {
    const database = "test_creative_recovery_fixture";
    vi.stubEnv(
      "CREATIVE_RECOVERY_TEST_DATABASE_URL",
      url.replace(allocation.database, database),
    );
    vi.stubEnv("CREATIVE_RECOVERY_TEST_SERVER_ADDRESS", "172.17.0.2");
    vi.stubEnv(
      "CREATIVE_RECOVERY_TEST_POSTMASTER_START",
      "2026-01-01T00:00:00Z",
    );
    vi.stubEnv(
      "NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST",
      manifest([{ ...allocation, database }]),
    );
    const fixture = creativeRecoveryAllocation();
    if (!fixture) throw new Error("Expected a disposable fixture");
    const connected = {
      database,
      directory: allocation.directory,
      oid: allocation.oid,
      owner: allocation.role,
      currentUser: allocation.role,
      sessionUser: allocation.role,
      serverVersionNum: Number(allocation.version),
      serverAddress: "172.17.0.2/32",
      serverPort: 5432,
      postmasterStart: "2026-01-01T00:00:00Z",
    };
    const unsafe = vi.fn().mockResolvedValue([connected]);
    const client = { unsafe } as unknown as Parameters<
      typeof fixture.verify
    >[0];
    await fixture.verify(client);
    for (const changed of [
      { oid: "12346" },
      { directory: "/tmp/other" },
      { postmasterStart: "2026-01-02T00:00:00Z" },
      { serverAddress: "172.17.0.3/32" },
      { serverPort: allocation.port },
      { sessionUser: "other" },
    ]) {
      unsafe.mockResolvedValueOnce([{ ...connected, ...changed }]);
      await expect(fixture.verify(client)).rejects.toThrow("differs");
    }
  });
});
