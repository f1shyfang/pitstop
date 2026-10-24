import { z } from "zod";

function usesVerifiedRemoteTls(databaseUrl: string) {
  const url = new URL(databaseUrl);
  const isLocalHost = ["localhost", "127.0.0.1", "[::1]"].includes(
    url.hostname,
  );

  return isLocalHost || url.searchParams.get("sslmode") === "verify-full";
}

export const serverEnvSchema = {
  DATABASE_URL: z
    .url({ protocol: /^postgres(?:ql)?$/ })
    .refine(usesVerifiedRemoteTls, {
      error: "Remote PostgreSQL URLs must use sslmode=verify-full.",
    }),
  DATABASE_URL_UNPOOLED: z
    .url({ protocol: /^postgres(?:ql)?$/ })
    .refine(usesVerifiedRemoteTls, {
      error: "Remote PostgreSQL URLs must use sslmode=verify-full.",
    })
    .optional(),
  APP_ORIGIN: z.url().optional(),
  CLERK_SECRET_KEY: z.string().min(1).optional(),
  CLERK_WORKSPACE_INVITES_VERIFIED: z.enum(["true", "false"]).optional(),
  INVITATION_DELIVERY: z.enum(["true", "false"]).optional(),
  INVITATION_SIGNING_KEYS: z.string().min(1).optional(),
  INVITATION_ACTIVE_KEY_ID: z.string().min(1).optional(),
  INTERNAL_JOB_TOKEN: z.string().min(1).optional(),
  INTERNAL_JOB_SCOPES: z.string().optional(),
};

export function loadServerEnv(runtimeEnv: {
  DATABASE_URL?: string;
  DATABASE_URL_UNPOOLED?: string;
  APP_ORIGIN?: string;
  CLERK_SECRET_KEY?: string;
  CLERK_WORKSPACE_INVITES_VERIFIED?: string;
  INVITATION_DELIVERY?: string;
  INVITATION_SIGNING_KEYS?: string;
  INVITATION_ACTIVE_KEY_ID?: string;
  INTERNAL_JOB_TOKEN?: string;
  INTERNAL_JOB_SCOPES?: string;
}) {
  return z.object(serverEnvSchema).parse(runtimeEnv);
}
