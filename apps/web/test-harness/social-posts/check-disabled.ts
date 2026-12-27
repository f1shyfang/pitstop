// Offline readiness only. No database, Clerk, browser, network or provider access.
import { constants } from "node:fs";
import { access, lstat } from "node:fs/promises";
import { disabledTarget, evidencePath } from "./pilot";

async function main() {
  const env = process.env;
  const required = [
    "VERIFY_SOCIAL_STAGE_HOST",
    "VERIFY_SOCIAL_STAGE_ORIGIN",
    "VERIFY_SOCIAL_ACTOR_ID",
    "VERIFY_SOCIAL_WORKSPACE_ID",
    "VERIFY_SOCIAL_WORKSPACE_NAME",
    "VERIFY_SOCIAL_BRAND_ID",
    "VERIFY_SOCIAL_EVIDENCE_DIR",
    "VERIFY_TOOLS_DIR",
  ];
  const missing = required.filter((key) => !env[key]);
  const result = {
    kind: "disabled-rehearsal",
    platform: "x",
    releaseApproved: false,
    providerCalls: 0,
  };
  try {
    const pin = disabledTarget(env);
    const output = await evidencePath(pin);
    await lstat(output).then(
      () => {
        throw new Error("Evidence path exists");
      },
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      },
    );
    if (env.CHROMIUM_EXECUTABLE_PATH)
      await access(env.CHROMIUM_EXECUTABLE_PATH, constants.X_OK);
    console.log(
      JSON.stringify({ ...result, status: "inputs-checked", signedIn: false }),
    );
  } catch {
    console.log(
      JSON.stringify({
        ...result,
        status: "blocked",
        missing,
        reason:
          "Check disabled mode, unset spend variables, staging scope, tools and fresh private evidence location.",
      }),
    );
    process.exitCode = 1;
  }
}
void main();
