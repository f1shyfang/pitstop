import { z } from "zod";
import { closeDb, getDb } from "@/lib/db";
import {
  outboundBillingRecoveryCapabilityForCli,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { createBillingIdentityAuthorization } from "@/modules/billing/infrastructure/identity-runtime";
import { createExistingOutboundObligationReconciler } from "@/modules/creative/outbound/infrastructure/billing";
import { executeConfiguredOutboundJobs } from "@/modules/creative/outbound/infrastructure/runtime";

const args = process.argv.slice(2);
const reconcileOnly = args.includes("--reconcile-only");
const jobsArg =
  args.find((arg) => arg.startsWith("--max-jobs="))?.split("=")[1] ?? "2";
if (
  args.some(
    (arg) => arg !== "--reconcile-only" && !/^--max-jobs=[12]$/.test(arg),
  )
)
  throw new Error("Use --max-jobs=1|2 and optional --reconcile-only.");
const maxJobs = z.union([z.literal(1), z.literal(2)]).parse(Number(jobsArg));
try {
  const recovery = createExistingOutboundObligationReconciler(
    getDb(),
    outboundBillingRecoveryCapabilityForCli(),
    createBillingIdentityAuthorization(),
  );
  const cleanup = await recovery.run({ maxJobs });
  const execution = reconcileOnly
    ? null
    : await executeConfiguredOutboundJobs(
        serviceCapabilityForCli("creative.jobs.run"),
        maxJobs,
      );
  console.log(JSON.stringify({ cleanup, execution }));
} finally {
  await closeDb();
}
