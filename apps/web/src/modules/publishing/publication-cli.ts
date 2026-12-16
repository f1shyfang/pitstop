import { closeDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { publicationBatchSchema } from "./application/pilot-publication-contract";
import { runDefaultPilotPublicationBatch } from "./infrastructure/pilot-publication-runtime";

function options(args: string[]) {
  const values: Record<string, number> = {};
  for (let index = 0; index < args.length; index++) {
    const flag = args[index],
      key =
        flag === "--limit"
          ? "maxJobs"
          : flag === "--runtime-ms"
            ? "maxRuntimeMs"
            : null,
      value = args[++index];
    if (!key || values[key] !== undefined || !value || !/^\d+$/u.test(value))
      throw new Error("invalid_publication_arguments");
    values[key] = Number(value);
  }
  return publicationBatchSchema.parse(values);
}
try {
  const cap = serviceCapabilityForCli("publishing.jobs.run");
  process.stdout.write(
    `${JSON.stringify(await runDefaultPilotPublicationBatch(cap, options(process.argv.slice(2))))}\n`,
  );
} catch {
  process.stderr.write("publishing_publication_unavailable\n");
  process.exitCode = 1;
} finally {
  await closeDb();
}
