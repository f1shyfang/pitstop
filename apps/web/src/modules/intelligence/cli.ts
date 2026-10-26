import { workerRequestSchema } from "./application/worker";
import { runIntelligenceWorkerFromCli } from "./infrastructure/worker-runtime";

function options(argv: string[]) {
  const values: Record<string, number> = {};
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    const option =
      argument === "--limit"
        ? "maxJobs"
        : argument === "--outbox-limit"
          ? "maxOutbox"
          : argument === "--runtime-ms"
            ? "maxRuntimeMs"
            : null;
    if (!option || values[option] !== undefined)
      throw new Error("invalid_worker_arguments");
    const raw = argv[++index];
    if (!raw || !/^\d+$/u.test(raw))
      throw new Error("invalid_worker_arguments");
    values[option] = Number(raw);
  }
  return workerRequestSchema.parse(values);
}

try {
  const result = await runIntelligenceWorkerFromCli(
    options(process.argv.slice(2)),
  );
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  const reason =
    error instanceof Error &&
    "reason" in error &&
    typeof error.reason === "string"
      ? error.reason
      : "worker_unavailable";
  process.stderr.write(`${reason}\n`);
  process.exitCode = 1;
}
