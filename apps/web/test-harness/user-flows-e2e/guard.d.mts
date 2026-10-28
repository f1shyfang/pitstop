export const USER_FLOWS_E2E_OPT_IN: "SLOWLANE_USER_FLOWS_E2E";
export const USER_FLOWS_E2E_MODE: "synthetic-clerk-v1";
export const USER_FLOWS_E2E_DATABASE_URL: string;
export const USER_FLOWS_E2E_APP_ORIGIN: "http://127.0.0.1:3210";
export function isHarnessRequested(
  env?: Readonly<Record<string, string | undefined>>,
): boolean;
export function assertHarnessEnvironment(
  env?: Readonly<Record<string, string | undefined>>,
): true;
