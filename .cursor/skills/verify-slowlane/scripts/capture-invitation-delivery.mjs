#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const appRequire = createRequire(path.join(root, "apps/web/package.json"));
const manifestArg = process.argv[2] ?? "";
const manifestPath = path.resolve(manifestArg);
const expectedWorkspaceId = process.argv[3] ?? "";
const expectedEmail = process.argv[4]?.trim().toLowerCase() ?? "";
if (!path.isAbsolute(manifestArg) || !expectedWorkspaceId || !expectedEmail)
  throw new Error("Run manifest, workspace ID and recipient are required.");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
if (manifest.cleaned || !manifest.scratch || !manifest.database || !manifest.url)
  throw new Error("Run manifest is not an active isolated instance.");
if (manifest.multi_member_verification !== true)
  throw new Error("The run was not launched with multi-member opt-in.");
const scratch = await realpath(manifest.scratch);
const pgData = await realpath(path.join(scratch, "pg"));
const pidLines = (await readFile(path.join(pgData, "postmaster.pid"), "utf8"))
  .trimEnd()
  .split("\n");
const databaseUrl = new URL(manifest.database);
const urlPort = Number(databaseUrl.port);
if (
  !["postgres:", "postgresql:"].includes(databaseUrl.protocol) ||
  databaseUrl.hostname !== "127.0.0.1" ||
  databaseUrl.pathname !== "/slowlane_verify" ||
  databaseUrl.search || databaseUrl.hash ||
  Number(pidLines[3]) !== urlPort ||
  (pidLines[1] ? await realpath(pidLines[1]).catch(() => "") : "") !== pgData ||
  (pidLines[4] ? await realpath(pidLines[4]).catch(() => "") : "") !== scratch
)
  throw new Error("Database target does not match the recorded isolated run.");
execFileSync("python3", [
  path.join(root, ".cursor/skills/verify-slowlane/scripts/control.py"),
  "doctor",
  manifestPath,
], { stdio: "ignore" });

const postgres = (await import(appRequire.resolve("postgres"))).default;
const client = postgres(manifest.database, { max: 1, connect_timeout: 4, idle_timeout: 2 });
try {
  const [identity] = await client.unsafe(`
    select current_database() as database_name, current_user,
      host(inet_server_addr()) as server_addr, inet_server_port() as server_port,
      current_setting('data_directory') as data_directory
  `);
  const sqlDataDir = identity?.data_directory ? await realpath(identity.data_directory).catch(() => "") : "";
  if (
    identity?.database_name !== "slowlane_verify" ||
    identity.current_user !== decodeURIComponent(databaseUrl.username) ||
    identity.server_addr !== "127.0.0.1" ||
    identity.server_port !== urlPort ||
    sqlDataDir !== pgData
  )
    throw new Error("Connected PostgreSQL identity does not match the isolated run.");
} finally {
  await client.end({ timeout: 2 });
}

process.env.DATABASE_URL = manifest.database;
process.env.DATABASE_URL_UNPOOLED = manifest.database;
process.env.APP_ORIGIN = manifest.url;
process.env.INVITATION_ACTIVE_KEY_ID = "verify";
process.env.INVITATION_SIGNING_KEYS = JSON.stringify({
  verify: (await readFile(path.join(scratch, "invitation-signing-key.txt"), "utf8")).trim(),
});

// This helper is called only by the isolated browser harness. It runs the
// production delivery lease/reconcile path while replacing only Clerk's
// external email adapter. The bearer URL is returned to the parent process
// over a pipe and is never written to a file or logged.
process.env.INTERNAL_JOB_TOKEN = randomBytes(48).toString("base64url");
process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";

const { getDb } = await import("@/lib/db");
const { identityInvitations, identityInvitationAttempts } = await import("@/lib/db/schema");
const { and, eq } = await import(appRequire.resolve("drizzle-orm"));
const { runInvitationDeliveriesWithDb } = await import("@/modules/identity/application/run-deliveries");
const { serviceCapabilityForCli } = await import("@/lib/jobs/service");
const db = getDb();
const queued = await db
  .select({ invitationId: identityInvitations.id, email: identityInvitations.email, workspaceId: identityInvitations.workspaceId })
  .from(identityInvitations)
  .innerJoin(identityInvitationAttempts, eq(identityInvitationAttempts.invitationId, identityInvitations.id))
  .where(and(
    eq(identityInvitationAttempts.status, "queued"),
    eq(identityInvitations.status, "pending"),
  ));
if (
  queued.length !== 1 ||
  queued[0].workspaceId !== expectedWorkspaceId ||
  queued[0].email !== expectedEmail
)
  throw new Error("Expected exactly one queued invitation in the isolated run.");

let capturedUrl = "";
const result = await runInvitationDeliveriesWithDb(
  db,
  serviceCapabilityForCli("identity.jobs.run"),
  { limit: 1 },
  {
    configured: true,
    async send(input) {
      const url = new URL(input.redirectUrl);
      if (
        url.origin !== new URL(manifest.url).origin ||
        url.protocol !== "http:" ||
        url.hostname !== "127.0.0.1" ||
        url.pathname !== "/invitations/accept" ||
        !url.hash.startsWith("#token=")
      )
        throw new Error("Captured invitation target was not the isolated app.");
      capturedUrl = input.redirectUrl;
      return { invitationId: "isolated-browser-capture" };
    },
  },
);

if (result.accepted !== 1 || result.failed || result.unknown || !capturedUrl)
  throw new Error("Isolated invitation delivery did not complete exactly once.");

process.stdout.write(JSON.stringify({ result, url: capturedUrl }));
await db.$client.end();
