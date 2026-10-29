import { createEnv } from "@t3-oss/env-nextjs";
import { serverEnvSchema } from "./server-env";

export const env = createEnv({
  server: serverEnvSchema,
  runtimeEnv: {
    DATABASE_URL: process.env.DATABASE_URL,
    APP_ORIGIN: process.env.APP_ORIGIN,
    CLERK_SECRET_KEY: process.env.CLERK_SECRET_KEY,
    CLERK_WORKSPACE_INVITES_VERIFIED:
      process.env.CLERK_WORKSPACE_INVITES_VERIFIED,
    INVITATION_DELIVERY: process.env.INVITATION_DELIVERY,
    INVITATION_SIGNING_KEYS: process.env.INVITATION_SIGNING_KEYS,
    INVITATION_ACTIVE_KEY_ID: process.env.INVITATION_ACTIVE_KEY_ID,
    INTERNAL_JOB_TOKEN: process.env.INTERNAL_JOB_TOKEN,
    INTERNAL_JOB_SCOPES: process.env.INTERNAL_JOB_SCOPES,

    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  },
});
