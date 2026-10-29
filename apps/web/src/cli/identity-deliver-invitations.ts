import { pathToFileURL } from "node:url";
import { closeDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { runInvitationDeliveries } from "@/modules/identity/application/run-deliveries";

export function parseRunnerLimit(args: readonly string[]): number | undefined {
  if (args.length === 0)
    throw new Error(
      "Usage: identity:deliver-invitations --once [--limit 1-25]",
    );
  let raw: string | undefined;
  let once = false;
  let limitSpecified = false;
  for (let index = 0; index < args.length; index++) {
    const current = args[index];
    if (current === "--once") {
      if (once) throw new Error("Use --once once.");
      once = true;
    } else if (current.startsWith("--limit=")) {
      if (limitSpecified) throw new Error("Use --limit once.");
      limitSpecified = true;
      raw = current.slice("--limit=".length);
    } else if (current === "--limit") {
      if (limitSpecified) throw new Error("Use --limit once.");
      limitSpecified = true;
      raw = args[index + 1];
      index++;
    } else {
      throw new Error(
        "Usage: identity:deliver-invitations --once [--limit 1-25]",
      );
    }
  }
  if (!once)
    throw new Error(
      "Usage: identity:deliver-invitations --once [--limit 1-25]",
    );
  if (!limitSpecified) return undefined;
  if (!raw || !/^[0-9]{1,2}$/.test(raw))
    throw new Error("--limit must be an integer from 1 to 25.");
  const limit = Number(raw);
  if (limit < 1 || limit > 25)
    throw new Error("--limit must be an integer from 1 to 25.");
  return limit;
}

export async function runIdentityInvitationCli(
  args: readonly string[] = process.argv.slice(2),
) {
  try {
    const limit = parseRunnerLimit(args);
    const capability = serviceCapabilityForCli("identity.jobs.run");
    const result = await runInvitationDeliveries(capability, { limit });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result;
  } finally {
    await closeDb();
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  runIdentityInvitationCli().catch(() => {
    process.stderr.write(
      "Invitation runner failed. Check server configuration and logs.\n",
    );
    process.exitCode = 1;
  });
}
