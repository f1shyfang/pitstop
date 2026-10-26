import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { isPreparedClerkEmailCode } from "./clerk-email-code-readiness.mjs";

const expectedIdentifier = "owner+clerk_test@example.com";
const expectedAttemptId = "sign_in_attempt_owned";
const originalClerk = globalThis.Clerk;

afterEach(() => {
  if (originalClerk === undefined) delete globalThis.Clerk;
  else globalThis.Clerk = originalClerk;
});

function prepareClerk({
  identifier = expectedIdentifier,
  attemptId = expectedAttemptId,
  status = "needs_client_trust",
  verificationStatus = "unverified",
  strategy = "email_code",
  error = null,
  expireAt = new Date(Date.now() + 60_000),
} = {}) {
  globalThis.Clerk = {
    client: {
      signIn: {
        id: attemptId,
        identifier,
        status,
        secondFactorVerification: {
          strategy,
          status: verificationStatus,
          error,
          expireAt,
        },
      },
    },
  };
}

const expected = {
  expectedIdentifier,
  expectedAttemptId,
};

test("fails closed when the Clerk client or sign-in attempt is missing", () => {
  delete globalThis.Clerk;
  assert.equal(isPreparedClerkEmailCode(expected), false);
  globalThis.Clerk = { client: { signIn: null } };
  assert.equal(isPreparedClerkEmailCode(expected), false);
});

test("fails closed when the email-code verification has not been prepared", () => {
  prepareClerk({ strategy: null, verificationStatus: null, expireAt: null });
  assert.equal(isPreparedClerkEmailCode(expected), false);
});

test("fails closed when the email-code verification has expired", () => {
  prepareClerk({ expireAt: new Date(Date.now() - 1) });
  assert.equal(isPreparedClerkEmailCode(expected), false);
});

test("fails closed when the verification is failed or has an error", () => {
  prepareClerk({ verificationStatus: "failed" });
  assert.equal(isPreparedClerkEmailCode(expected), false);
  prepareClerk({ error: { code: "verification_not_sent" } });
  assert.equal(isPreparedClerkEmailCode(expected), false);
});

test("fails closed when the identifier or sign-in attempt differs", () => {
  prepareClerk({ identifier: "other+clerk_test@example.com" });
  assert.equal(isPreparedClerkEmailCode(expected), false);
  prepareClerk({ attemptId: "another_sign_in_attempt" });
  assert.equal(isPreparedClerkEmailCode(expected), false);
});

test("accepts a prepared email-code verification for the same client-trust attempt", () => {
  prepareClerk({ status: "needs_client_trust" });
  assert.equal(isPreparedClerkEmailCode(expected), true);
});

test("accepts a prepared email-code verification for the same second-factor attempt", () => {
  prepareClerk({ status: "needs_second_factor" });
  assert.equal(isPreparedClerkEmailCode(expected), true);
});
