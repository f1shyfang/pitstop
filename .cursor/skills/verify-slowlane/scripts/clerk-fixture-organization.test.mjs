import assert from "node:assert/strict";
import test from "node:test";
import { createFixtureOrganization } from "./clerk-fixture-organization.mjs";

test("retains the exact owned organization for enabled instances", async () => {
  const input = { name: "Verification", createdBy: "owned-test-user" };
  const organization = { id: "owned-org", name: input.name };
  const result = await createFixtureOrganization(
    {
      organizations: {
        async createOrganization(actual) {
          assert.equal(actual, input);
          return organization;
        },
      },
    },
    input,
  );
  assert.equal(result, organization);
});

test("only the explicit disabled-instance response permits no organization", async () => {
  const disabled = {
    status: 403,
    errors: [{ code: "organization_not_enabled_in_instance" }],
  };
  for (const error of [
    disabled,
    { ...disabled, status: 401 },
    { status: 403, errors: [{ code: "organization_creation_forbidden" }] },
    { ...disabled, errors: [...disabled.errors, { code: "other_error" }] },
    new Error("network unavailable"),
  ]) {
    const clerk = {
      organizations: { createOrganization: async () => Promise.reject(error) },
    };
    if (error === disabled) {
      assert.equal(await createFixtureOrganization(clerk, {}), null);
    } else {
      await assert.rejects(
        createFixtureOrganization(clerk, {}),
        (e) => e === error,
      );
    }
  }
});
