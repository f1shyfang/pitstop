import { describe, expect, it } from "vitest";
import {
  assertHarnessEnvironment,
  isHarnessRequested,
  USER_FLOWS_E2E_APP_ORIGIN,
  USER_FLOWS_E2E_DATABASE_URL,
  USER_FLOWS_E2E_MODE,
  USER_FLOWS_E2E_OPT_IN,
} from "./guard.mjs";
import { userFlowsSubject } from "./subjects";

function validHarnessEnvironment(): Record<string, string | undefined> {
  return {
    NODE_ENV: "development",
    [USER_FLOWS_E2E_OPT_IN]: USER_FLOWS_E2E_MODE,
    DATABASE_URL: USER_FLOWS_E2E_DATABASE_URL,
    APP_ORIGIN: USER_FLOWS_E2E_APP_ORIGIN,
    INVITATION_SIGNING_KEYS: "local-test-signing-key-material",
    INVITATION_ACTIVE_KEY_ID: "e2e-local",
    INTERNAL_JOB_TOKEN: "local-test-capability-token",
  };
}

describe("user-flow harness guard", () => {
  it("leaves the default config path disabled unless the explicit key is set", () => {
    expect(isHarnessRequested({})).toBe(false);
    expect(isHarnessRequested({ [USER_FLOWS_E2E_OPT_IN]: "" })).toBe(true);
    expect(() => assertHarnessEnvironment({})).toThrow(/must equal/);
  });

  it("accepts only the exact local development target", () => {
    expect(assertHarnessEnvironment(validHarnessEnvironment())).toBe(true);
    for (const [name, value] of [
      ["NODE_ENV", "production"],
      ["DATABASE_URL", "postgres://user:secret@example.test:5432/app"],
      ["DATABASE_URL", "postgres://slowlane_test@127.0.0.1:55433/slowlane_test_user_flows_20261029"],
      ["APP_ORIGIN", "http://localhost:3210"],
      ["APP_ORIGIN", "http://127.0.0.1:3000"],
      ["PORT", "3211"],
      ["HOSTNAME", "0.0.0.0"],
      ["INVITATION_DELIVERY", "clerk"],
    ] as const) {
      expect(() =>
        assertHarnessEnvironment({
          ...validHarnessEnvironment(),
          [name]: value,
        }),
      ).toThrow();
    }
  });

  it("rejects live Clerk and provider credentials without printing values", () => {
    for (const name of [
      "CLERK_SECRET_KEY",
      "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
      "STRIPE_SECRET_KEY",
      "AWS_ACCESS_KEY_ID",
      "REPLICATE_API_TOKEN",
      "GOOGLE_APPLICATION_CREDENTIALS",
    ]) {
      try {
        assertHarnessEnvironment({
          ...validHarnessEnvironment(),
          [name]: "must-not-appear-in-error-output",
        });
        throw new Error(`${name} was accepted by the local harness guard.`);
      } catch (error) {
        expect(String(error)).toContain(name);
        expect(String(error)).not.toContain("must-not-appear-in-error-output");
      }
    }
  });

  it("maps only the three closed synthetic cookie subjects", () => {
    expect(userFlowsSubject(undefined)).toBeNull();
    expect(userFlowsSubject("user_e2e_owner")).toBeNull();
    expect(userFlowsSubject("owner;admin=true")).toBeNull();
    expect(userFlowsSubject("unknown")).toBeNull();
    expect(userFlowsSubject("owner")?.clerkUserId).toBe("user_e2e_owner");
    expect(userFlowsSubject("member")?.sessionId).toBe("sess_e2e_member");
    expect(userFlowsSubject("outsider")?.profile.emailAddresses[0]?.emailAddress).toBe(
      "outsider@slowlane-e2e.invalid",
    );
  });
});
