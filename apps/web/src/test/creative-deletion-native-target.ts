import assert from "node:assert/strict";
import { isIP } from "node:net";
import {
  assertNativeDatabaseIdentity,
  type NativeDatabaseIdentity,
  nativeAllocationForUrl,
} from "./native-database-allocation";

type Environment = Readonly<Record<string, string | undefined>>;
function locator(raw: string) {
  const url = new URL(raw);
  const host = ["localhost", "[::1]"].includes(url.hostname)
    ? "127.0.0.1"
    : url.hostname;
  return `${host}:${url.port || "5432"}${decodeURIComponent(url.pathname)}`;
}
/** URL checks happen before connecting; CI cannot bypass them. */
export function assertCreativeDeletionTestTarget(
  raw: string,
  env: Environment = process.env,
): string {
  const target = new URL(raw);
  assert(
    ["postgres:", "postgresql:"].includes(target.protocol) &&
      target.hostname === "127.0.0.1" &&
      /^\/test_[a-z0-9_]+$/i.test(target.pathname) &&
      /^\d+$/.test(target.port) &&
      Number(target.port) > 0 &&
      Number(target.port) <= 65535 &&
      !target.search &&
      !target.hash,
    "Creative deletion requires an explicit isolated loopback test_ database URL",
  );
  for (const key of ["DATABASE_URL", "DATABASE_URL_UNPOOLED"])
    assert(
      !env[key] || locator(env[key]) !== locator(raw),
      "Creative deletion target must differ from application databases",
    );
  return raw;
}

/** Pin the operator allocation or this workflow's exact disposable pg16 service.
 * This helper never connects to or mutates a database. */
export function creativeDeletionNativeTarget(
  raw: string,
  env: Environment = process.env,
) {
  assertCreativeDeletionTestTarget(raw, env);
  let expected: NativeDatabaseIdentity;
  let kind: "allocation" | "ci";
  let extensionVersions: Record<string, string> | undefined;
  if (env.CI === "true") {
    const target = new URL(raw);
    assert(
      target.pathname === "/test_brand_kit_ci" &&
        decodeURIComponent(target.username) === "brand_kit_ci" &&
        decodeURIComponent(target.password) === "brand_kit_ci_password",
      "Creative deletion CI target must be the disposable Brand service",
    );
    assert(
      /^\d{1,5}$/.test(env.CREATIVE_DELETION_CI_MAPPED_PORT ?? "") &&
        Number(env.CREATIVE_DELETION_CI_MAPPED_PORT) === Number(target.port),
      "Creative deletion CI mapped port mismatch",
    );
    const address = env.CREATIVE_DELETION_CI_SERVER_ADDRESS;
    assert(
      address &&
        isIP(address) === 4 &&
        (/^10\./.test(address) ||
          /^192\.168\./.test(address) ||
          /^172\.(1[6-9]|2[0-9]|3[01])\./.test(address)),
      "Creative deletion requires the attested private container IPv4 address",
    );
    assert(
      env.CREATIVE_DELETION_CI_SERVER_IDENTITY,
      "Creative deletion CI server identity is required",
    );
    const server = JSON.parse(env.CREATIVE_DELETION_CI_SERVER_IDENTITY);
    assert(server && typeof server === "object" && !Array.isArray(server));
    assert.deepEqual(
      Object.keys(server).sort(),
      ["directory", "version", "database", "role", "port", "oid"].sort(),
      "Unexpected CI identity fields",
    );
    assert(
      server.directory === "/var/lib/postgresql/data" &&
        typeof server.version === "string" &&
        /^160\d{3}$/.test(server.version) &&
        server.database === "test_brand_kit_ci" &&
        server.role === "brand_kit_ci" &&
        server.port === 5432 &&
        typeof server.oid === "string" &&
        /^[1-9][0-9]*$/.test(server.oid),
      "Creative deletion CI service identity does not match the fresh pg16 image",
    );
    expected = { ...server, address };
    assert(
      env.CREATIVE_DELETION_CI_EXTENSION_VERSIONS,
      "Creative deletion CI extension identity is required",
    );
    extensionVersions = JSON.parse(env.CREATIVE_DELETION_CI_EXTENSION_VERSIONS);
    assert(
      extensionVersions &&
        typeof extensionVersions === "object" &&
        !Array.isArray(extensionVersions),
    );
    assert.deepEqual(Object.keys(extensionVersions).sort(), [
      "pgcrypto",
      "vector",
    ]);
    assert(
      Object.values(extensionVersions).every(
        (value) =>
          typeof value === "string" && /^[0-9]+(?:\.[0-9]+){1,2}$/.test(value),
      ),
      "Invalid CI extension version identity",
    );
    kind = "ci";
  } else {
    assert(
      env.NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST,
      "Explicit owned native allocation manifest is required",
    );
    const allocation = nativeAllocationForUrl(
      raw,
      env.NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST,
    );
    assert(allocation, "Explicit owned native allocation manifest is required");
    expected = allocation;
    kind = "allocation";
  }
  return {
    kind,
    assertIdentity(actual: NativeDatabaseIdentity) {
      assertNativeDatabaseIdentity(expected, actual);
    },
    assertExtensions(
      actual: ReadonlyArray<{
        extname: string;
        extversion: string;
        nspname: string;
      }>,
    ) {
      assert.deepEqual(actual.map((e) => e.extname).sort(), [
        "pgcrypto",
        "vector",
      ]);
      assert(
        actual.every(
          (e) =>
            e.nspname === "public" &&
            typeof e.extversion === "string" &&
            e.extversion.length > 0,
        ),
        "Required extensions must be installed in public",
      );
      if (extensionVersions)
        assert.deepEqual(
          Object.fromEntries(actual.map((e) => [e.extname, e.extversion])),
          extensionVersions,
          "CI extension identity changed",
        );
    },
  };
}
