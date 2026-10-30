export const USER_FLOWS_E2E_OPT_IN = "SLOWLANE_USER_FLOWS_E2E";
export const USER_FLOWS_E2E_MODE = "synthetic-clerk-v1";
export const USER_FLOWS_E2E_DATABASE_URL =
  "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_user_flows_20261029";
export const USER_FLOWS_E2E_APP_ORIGIN = "http://127.0.0.1:3210";

const locallyProvidedSecrets = new Set([
  "INVITATION_SIGNING_KEYS",
  "INVITATION_ACTIVE_KEY_ID",
  "INTERNAL_JOB_TOKEN",
  "PLANNING_CURSOR_SECRET",
]);

/** @param {Record<string, string | undefined>} [env] */
export function isHarnessRequested(env = process.env) {
  return env[USER_FLOWS_E2E_OPT_IN] !== undefined;
}

/** @param {Record<string, string | undefined>} [env] */
export function assertHarnessEnvironment(env = process.env) {
  if (env[USER_FLOWS_E2E_OPT_IN] !== USER_FLOWS_E2E_MODE) {
    throw new Error(
      `${USER_FLOWS_E2E_OPT_IN} must equal ${USER_FLOWS_E2E_MODE}.`,
    );
  }
  if (env.NODE_ENV !== "development") {
    throw new Error("The synthetic Clerk harness only runs in development.");
  }
  if (env.DATABASE_URL !== USER_FLOWS_E2E_DATABASE_URL) {
    throw new Error(
      "The synthetic Clerk harness requires its exact local test database URL.",
    );
  }
  if (
    env.DATABASE_URL_UNPOOLED !== undefined &&
    env.DATABASE_URL_UNPOOLED !== USER_FLOWS_E2E_DATABASE_URL
  ) {
    throw new Error(
      "DATABASE_URL_UNPOOLED must be absent or the exact local test database URL.",
    );
  }
  if (env.APP_ORIGIN !== USER_FLOWS_E2E_APP_ORIGIN) {
    throw new Error(
      "The synthetic Clerk harness requires its exact local APP_ORIGIN.",
    );
  }
  if (env.PORT !== undefined && env.PORT !== "3210") {
    throw new Error("The synthetic Clerk harness only permits port 3210.");
  }
  if (env.HOSTNAME !== undefined && env.HOSTNAME !== "127.0.0.1") {
    throw new Error(
      "The synthetic Clerk harness only permits loopback binding.",
    );
  }
  if (env.INVITATION_DELIVERY === "clerk") {
    throw new Error(
      "The synthetic Clerk harness cannot enable live invitation delivery.",
    );
  }
  if (
    env.PLANNING_CURSOR_SECRET !== undefined &&
    (typeof env.PLANNING_CURSOR_SECRET !== "string" ||
      !/^[0-9a-f]{64}$/u.test(env.PLANNING_CURSOR_SECRET))
  ) {
    throw new Error(
      "PLANNING_CURSOR_SECRET must be 64 lowercase hexadecimal characters.",
    );
  }

  const credentialNames = Object.entries(env)
    .filter(([name, value]) => {
      if (typeof value !== "string" || value.trim() === "") return false;
      if (locallyProvidedSecrets.has(name)) return false;
      return (
        /^NEXT_PUBLIC_CLERK_/i.test(name) ||
        /^CLERK_(?:SECRET|PUBLISHABLE|JWT|WEBHOOK)/i.test(name) ||
        /_ACCESS_KEY_ID$/i.test(name) ||
        /(?:SECRET(?:_KEY)?|TOKEN|API_KEY|ACCESS_KEY|PRIVATE_KEY|SIGNING_KEY|WEBHOOK_SECRET|PASSWORD|CREDENTIALS?)$/i.test(
          name,
        )
      );
    })
    .map(([name]) => name)
    .sort();
  if (credentialNames.length > 0) {
    throw new Error(
      `The synthetic Clerk harness refuses provider credentials: ${credentialNames.join(", ")}.`,
    );
  }

  return true;
}
