import assert from "node:assert/strict";
import test from "node:test";
import { validateBrandCiTarget } from "./verify-brand-ci-database.mjs";

const migrationUrl =
  "postgres://brand_kit_ci:brand_kit_ci_password@127.0.0.1:54321/brand_kit_ci";
const testUrl =
  "postgres://brand_kit_ci:brand_kit_ci_password@127.0.0.1:54321/test_brand_kit_ci";
const environment = Object.freeze({
  DATABASE_URL: migrationUrl,
  DATABASE_URL_UNPOOLED: migrationUrl,
  TEST_DATABASE_URL: testUrl,
  TEST_DATABASE_URL_UNPOOLED: testUrl,
});

test("accepts separate migration and isolated test databases on one loopback service", () => {
  assert.deepEqual(validateBrandCiTarget(environment), {
    migrationUrl,
    testUrl,
  });
});

test("rejects non-loopback database targets before connecting", () => {
  const external = migrationUrl.replace("127.0.0.1", "db.example.net");
  assert.throws(
    () =>
      validateBrandCiTarget({
        ...environment,
        DATABASE_URL: external,
        DATABASE_URL_UNPOOLED: external,
      }),
    /loopback service host/u,
  );
});

test("rejects mismatched credentials or database names", () => {
  for (const unsafeUrl of [
    migrationUrl.replace("brand_kit_ci_password", "production-secret"),
    migrationUrl.replace("/brand_kit_ci", "/production"),
    migrationUrl.replace("brand_kit_ci:", "postgres:"),
  ]) {
    assert.throws(() =>
      validateBrandCiTarget({
        ...environment,
        DATABASE_URL: unsafeUrl,
        DATABASE_URL_UNPOOLED: unsafeUrl,
      }),
    );
  }
});

test("rejects connection-option overrides and missing URLs instead of falling back", () => {
  const overridden = `${migrationUrl}?options=-c%20search_path=public`;
  assert.throws(
    () =>
      validateBrandCiTarget({
        ...environment,
        DATABASE_URL: overridden,
        DATABASE_URL_UNPOOLED: overridden,
      }),
    /service connection options/u,
  );
  assert.throws(
    () => validateBrandCiTarget({ ...environment, TEST_DATABASE_URL: "" }),
    /TEST_DATABASE_URL is required/u,
  );
});

test("requires the migration and test URLs to share the same mapped service", () => {
  const otherPort = testUrl.replace(":54321", ":54322");
  assert.throws(
    () =>
      validateBrandCiTarget({
        ...environment,
        TEST_DATABASE_URL: otherPort,
        TEST_DATABASE_URL_UNPOOLED: otherPort,
      }),
    /same CI service/u,
  );
});
