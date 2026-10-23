import { z } from "zod";

export const serverEnvSchema = {
  DATABASE_URL: z.url({ protocol: /^postgres(?:ql)?$/ }),
};

export function loadServerEnv(runtimeEnv: { DATABASE_URL?: string }) {
  return z.object(serverEnvSchema).parse(runtimeEnv);
}
