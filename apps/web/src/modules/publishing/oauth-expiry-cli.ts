import { closeDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { pilotOAuthExpiryRequestSchema } from "./application/pilot-oauth-recovery-contract";
import { runDefaultPilotOAuthExpiryBatch } from "./infrastructure/pilot-oauth-expiry-runtime";

function options(args: string[]) {
  const values: Record<string, number> = {};
  for (let index = 0; index < args.length; index++) {
    const flag = args[index],
      name =
        flag === "--limit"
          ? "maxFlows"
          : flag === "--runtime-ms"
            ? "maxRuntimeMs"
            : null;
    const value = args[++index];
    if (!name || values[name] !== undefined || !value || !/^\d+$/u.test(value))
      throw new Error("invalid_oauth_expiry_arguments");
    values[name] = Number(value);
  }
  return pilotOAuthExpiryRequestSchema.parse(values);
}
try {
  const capability = serviceCapabilityForCli("publishing.jobs.run");
  process.stdout.write(
    `${JSON.stringify(await runDefaultPilotOAuthExpiryBatch(capability, options(process.argv.slice(2))))}\n`,
  );
} catch {
  process.stderr.write("publishing_oauth_expiry_unavailable\n");
  process.exitCode = 1;
} finally {
  await closeDb();
}
