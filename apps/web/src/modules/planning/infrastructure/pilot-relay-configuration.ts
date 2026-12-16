import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { requireConfiguredServiceCapability } from "@/lib/jobs/service";

const schema = z.strictObject({
  endpoint: z.string().min(1).max(2048),
  credential: z
    .string()
    .min(32)
    .max(4096)
    .regex(/^[A-Za-z0-9._~+/-]+=*$/u),
  model: z
    .string()
    .min(1)
    .max(120)
    .regex(/^[A-Za-z0-9._:/-]+$/u),
});
/** Server-private original configuration snapshot. No raw secret in a DTO,
 * database row, log or read-only producer binding report. No paid fallback. */
export function readPilotRelayConfiguration(): Readonly<{
  configuration: Readonly<z.infer<typeof schema>>;
  fingerprint: string;
}> | null {
  const input = {
    endpoint: process.env.PLANNING_RELAY_GATEWAY_URL,
    credential: process.env.PLANNING_RELAY_GATEWAY_TOKEN,
    model:
      process.env.PLANNING_RELAY_GATEWAY_MODEL ??
      process.env.PLANNING_RELAY_MODEL,
  };
  const parsed = schema.safeParse(input);
  if (!parsed.success) return null;
  try {
    const endpoint = new URL(parsed.data.endpoint),
      local =
        process.env.NODE_ENV === "test" &&
        endpoint.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname);
    if (
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash ||
      (endpoint.protocol !== "https:" && !local)
    )
      return null;
    const configuration = Object.freeze({
      ...parsed.data,
      endpoint: endpoint.toString().replace(/\/$/u, ""),
    });
    return Object.freeze({
      configuration,
      fingerprint: createHash("sha256")
        .update(
          JSON.stringify([
            "planning-pilot-relay-configuration-v1",
            configuration.endpoint,
            configuration.credential,
            configuration.model,
          ]),
          "utf8",
        )
        .digest("hex"),
    });
  } catch {
    return null;
  }
}
export function pilotRelaySessionSecret(): Readonly<{
  secret: string;
  keyRef: string;
}> | null {
  const secret =
    process.env.PLANNING_CURSOR_SECRET ?? process.env.CLERK_SECRET_KEY;
  if (!secret || secret.length < 32 || secret.length > 4096) return null;
  return Object.freeze({
    secret,
    keyRef: createHash("sha256")
      .update("planning-pilot-relay-session-key-v1\0")
      .update(secret, "utf8")
      .digest("hex"),
  });
}

export function pilotRelayAdmissionEnabled() {
  return process.env.PLANNING_RELAY_PILOT_ADMISSION_ENABLED === "true";
}

export function readPilotRelayAdmissionConfiguration() {
  if (!pilotRelayAdmissionEnabled()) return null;
  try {
    requireConfiguredServiceCapability("planning.jobs.run");
  } catch (error) {
    if (error instanceof IdentityError) return null;
    throw error;
  }
  const settings = readPilotRelayConfiguration();
  const session = pilotRelaySessionSecret();
  return settings && session ? { settings, session } : null;
}
