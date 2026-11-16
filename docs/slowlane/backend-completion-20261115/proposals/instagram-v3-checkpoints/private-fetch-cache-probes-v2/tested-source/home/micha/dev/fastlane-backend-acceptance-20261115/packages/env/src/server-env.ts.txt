import { z } from "zod";

const blankToUndefined = (value: unknown) => (value === "" ? undefined : value);
const optionalSecret = z.preprocess(
  blankToUndefined,
  z.string().min(1).optional(),
);
const optionalUrl = z.preprocess(blankToUndefined, z.url().optional());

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
  APP_ORIGIN: optionalUrl,
  CLERK_SECRET_KEY: optionalSecret,
  CLERK_WORKSPACE_INVITES_VERIFIED: z.enum(["true", "false"]).optional(),
  INVITATION_DELIVERY: z.enum(["disabled", "clerk"]).optional(),
  INVITATION_SIGNING_KEYS: optionalSecret,
  INVITATION_ACTIVE_KEY_ID: optionalSecret,
  INTERNAL_JOB_TOKEN: optionalSecret,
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
