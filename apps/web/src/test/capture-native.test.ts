import { expect, it } from "vitest";
import { captureAllocation } from "./capture-native.test-fixture";

const url = "postgres://test@127.0.0.1:55484/test_capture";
it("requires the dedicated opt-in before opening a verified fixture", () => {
  expect(captureAllocation({ TEST_DATABASE_URL: url })).toBeUndefined();
  expect(captureAllocation({ CAPTURE_CANONICAL_TEST_DATABASE_URL: url })).toBe(
    url,
  );
});
it.each([
  "TEST_DATABASE_URL",
  "TEST_DATABASE_URL_UNPOOLED",
  "BILLING_CAPTURE_TEST_DATABASE_URL",
  "BILLING_CAPTURE_TERMINAL_TEST_DATABASE_URL",
  "SLOWLANE_PROVISIONING_PROJECTION_EXPECTED_DATABASE_OID",
])("rejects a simultaneous %s grant", (key) => {
  expect(() =>
    captureAllocation({
      CAPTURE_CANONICAL_TEST_DATABASE_URL: url,
      [key]: "other",
    }),
  ).toThrow(/isolated allocation/);
});
it("rejects application aliases and historical grants before connecting", () => {
  expect(() =>
    captureAllocation({
      CAPTURE_CANONICAL_TEST_DATABASE_URL: url,
      DATABASE_URL: "postgres://app@localhost:55484/test_capture",
    }),
  ).toThrow(/application/);
  for (const name of [
    "test_identitycanonical_20261105",
    "test_mvp_workspace_20261105",
  ])
    expect(() =>
      captureAllocation({
        CAPTURE_CANONICAL_TEST_DATABASE_URL: `postgres://backend_test@127.0.0.1:55484/${name}`,
      }),
    ).toThrow(/Historical/);
});
