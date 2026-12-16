import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertCreativeDeletionTestTarget,
  creativeDeletionNativeTarget,
} from "./creative-deletion-native-target";

const ciUrl =
  "postgres://brand_kit_ci:brand_kit_ci_password@127.0.0.1:55499/test_brand_kit_ci";
const server = {
  directory: "/var/lib/postgresql/data",
  version: "160014",
  database: "test_brand_kit_ci",
  role: "brand_kit_ci",
  port: 5432,
  oid: "16425",
};
const actual = { ...server, address: "172.18.0.2" };
const ci = {
  CI: "true",
  CREATIVE_DELETION_CI_MAPPED_PORT: "55499",
  CREATIVE_DELETION_CI_SERVER_ADDRESS: "172.18.0.2",
  CREATIVE_DELETION_CI_SERVER_IDENTITY: JSON.stringify(server),
  CREATIVE_DELETION_CI_EXTENSION_VERSIONS: JSON.stringify({
    pgcrypto: "1.3",
    vector: "0.8.1",
  }),
};
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});
describe("Creative deletion native target guard", () => {
  it("separately pins mapped loopback URL and actual private container identity", () => {
    const target = creativeDeletionNativeTarget(ciUrl, ci);
    expect(target.kind).toBe("ci");
    expect(() => target.assertIdentity(actual)).not.toThrow();
    expect(() =>
      target.assertIdentity({ ...actual, address: "127.0.0.1" }),
    ).toThrow();
    expect(() => target.assertIdentity({ ...actual, port: 55499 })).toThrow();
    expect(() =>
      target.assertIdentity({ ...actual, version: "160015" }),
    ).toThrow();
    expect(() => target.assertIdentity({ ...actual, oid: "16426" })).toThrow();
  });
  it("pins hosted extension versions to actual attestation rather than the local installation", () => {
    const target = creativeDeletionNativeTarget(ciUrl, ci);
    expect(() =>
      target.assertExtensions([
        { extname: "vector", extversion: "0.8.1", nspname: "public" },
        { extname: "pgcrypto", extversion: "1.3", nspname: "public" },
      ]),
    ).not.toThrow();
    expect(() =>
      target.assertExtensions([
        { extname: "vector", extversion: "0.8.7", nspname: "public" },
        { extname: "pgcrypto", extversion: "1.3", nspname: "public" },
      ]),
    ).toThrow();
  });
  for (const raw of [
    ciUrl.replace("127.0.0.1", "production.example.com"),
    ciUrl.replace("/test_brand_kit_ci", "/brand_kit_ci"),
    `${ciUrl}?sslmode=disable`,
    `${ciUrl}#fragment`,
    ciUrl.replace(":55499", ""),
    ciUrl.replace("brand_kit_ci_password", "other"),
    ciUrl.replace("/test_brand_kit_ci", "/test_other"),
  ])
    it("rejects a noncanonical CI target", () => {
      expect(() => creativeDeletionNativeTarget(raw, ci)).toThrow();
    });
  it("rejects missing or changed CI attestations without falling back", () => {
    for (const key of [
      "CREATIVE_DELETION_CI_MAPPED_PORT",
      "CREATIVE_DELETION_CI_SERVER_ADDRESS",
      "CREATIVE_DELETION_CI_SERVER_IDENTITY",
      "CREATIVE_DELETION_CI_EXTENSION_VERSIONS",
    ])
      expect(() =>
        creativeDeletionNativeTarget(ciUrl, { ...ci, [key]: undefined }),
      ).toThrow();
    for (const changed of [
      { ...server, version: "170012" },
      { ...server, role: "postgres" },
      { ...server, port: 55499 },
      { ...server, directory: "/production/data" },
      { ...server, oid: 16425 },
      { ...server, extra: true },
    ])
      expect(() =>
        creativeDeletionNativeTarget(ciUrl, {
          ...ci,
          CREATIVE_DELETION_CI_SERVER_IDENTITY: JSON.stringify(changed),
        }),
      ).toThrow();
    expect(() =>
      creativeDeletionNativeTarget(ciUrl, {
        ...ci,
        CREATIVE_DELETION_CI_SERVER_ADDRESS: "8.8.8.8",
      }),
    ).toThrow();
  });
  it("rejects application collisions including loopback aliases and different credentials", () => {
    expect(() =>
      assertCreativeDeletionTestTarget(ciUrl, {
        DATABASE_URL: "postgres://different@localhost:55499/test_brand_kit_ci",
      }),
    ).toThrow();
    expect(() =>
      assertCreativeDeletionTestTarget(ciUrl, { DATABASE_URL_UNPOOLED: ciUrl }),
    ).toThrow();
    expect(() =>
      creativeDeletionNativeTarget(ciUrl, {
        ...ci,
        DATABASE_URL: ciUrl.replace("/test_brand_kit_ci", "/brand_kit_ci"),
      }),
    ).not.toThrow();
  });
  it("retains exact operator-manifest checks for local allocations", () => {
    const folder = mkdtempSync(join(tmpdir(), "creative-deletion-target-"));
    folders.push(folder);
    const manifest = join(folder, "allocation.json");
    const allocation = {
      directory: "/tmp/owned/data",
      version: "170012",
      database: "test_owned",
      role: "owned",
      address: "127.0.0.1",
      port: 55491,
      oid: "12345",
    };
    writeFileSync(
      manifest,
      JSON.stringify({ version: 1, allocations: [allocation] }),
    );
    const target = creativeDeletionNativeTarget(
      "postgres://owned@127.0.0.1:55491/test_owned",
      { NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST: manifest },
    );
    expect(target.kind).toBe("allocation");
    expect(() => target.assertIdentity(allocation)).not.toThrow();
    expect(() =>
      target.assertIdentity({ ...allocation, oid: "12346" }),
    ).toThrow();
    expect(() => creativeDeletionNativeTarget(ciUrl, {})).toThrow();
  });
});
