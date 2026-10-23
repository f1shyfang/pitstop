import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

const serverSchema = {
  DATABASE_URL: z.url(),
};

export function loadServerEnv(runtimeEnv: { DATABASE_URL?: string }) {
  return createEnv({
    server: serverSchema,
    runtimeEnv: { DATABASE_URL: runtimeEnv.DATABASE_URL },
  });
}

export const env = loadServerEnv({ DATABASE_URL: process.env.DATABASE_URL });
