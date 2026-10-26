import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import {
  ALLOWED_RECOVERY_DATABASE_NAMES,
  assertLocalConnectionUrl,
} from "./local-guard";
import { CANONICAL_MIGRATIONS, RECOVERY_SOURCE } from "./manifest";

export const REQUIRED_GRANT_FILE = "/tmp/slowlane-metadata-grant-20261026.json";
export const GRANT_MODES = [
  "catalog-controls",
  "prefix-replay",
  "drizzle-pull",
  "kit-generate",
  "registered-fresh",
  "registered-upgrade",
] as const;
export type GrantMode = (typeof GRANT_MODES)[number];

export type RecoveryGrant = {
  version: 1;
  purpose: "metadata-recovery";
  sourceCommit: string;
  harnessCommit: string;
  canonicalMigrations: Record<string, string>;
  allowedModes: GrantMode[];
  database: {
    host: "localhost" | "127.0.0.1" | "::1";
    port: number;
    name:
      | "slowlane_metadata_prefix_20261026"
      | "slowlane_metadata_registered_20261026";
    expectedOid: string;
    role: string;
  };
  issuedAt: string;
};

const execFileAsync = promisify(execFile);

export function validateGrantShape(
  value: unknown,
  requiredMode: GrantMode,
): RecoveryGrant {
  if (!value || typeof value !== "object")
    throw new Error("Grant must be a JSON object");
  const grant = value as Partial<RecoveryGrant>;
  if (grant.version !== 1 || grant.purpose !== "metadata-recovery")
    throw new Error("Grant purpose/version does not match metadata recovery");
  if (grant.sourceCommit !== RECOVERY_SOURCE)
    throw new Error("Grant source commit is stale or mismatched");
  if (!grant.harnessCommit || !/^[0-9a-f]{40}$/.test(grant.harnessCommit))
    throw new Error("Grant harness commit is missing or invalid");
  const expectedHashes = Object.fromEntries(CANONICAL_MIGRATIONS);
  const actualHashes = grant.canonicalMigrations;
  if (
    !actualHashes ||
    Object.keys(actualHashes).length !== Object.keys(expectedHashes).length ||
    Object.entries(expectedHashes).some(
      ([file, digest]) => actualHashes[file] !== digest,
    )
  ) {
    throw new Error(
      "Grant canonical migration hash inventory is stale or mismatched",
    );
  }
  if (
    !Array.isArray(grant.allowedModes) ||
    !GRANT_MODES.includes(requiredMode) ||
    !grant.allowedModes.includes(requiredMode)
  ) {
    throw new Error(`Grant does not allow mode '${requiredMode}'`);
  }
  if (grant.allowedModes.some((mode) => !GRANT_MODES.includes(mode)))
    throw new Error("Grant contains an unsupported mode");
  if (
    grant.allowedModes.includes("catalog-controls") &&
    (grant.allowedModes.length !== 1 ||
      grant.allowedModes[0] !== "catalog-controls")
  ) {
    throw new Error(
      "Catalog controls grant must allow only catalog-controls mode",
    );
  }
  const db = grant.database;
  if (!db || !ALLOWED_RECOVERY_DATABASE_NAMES.has(db.name))
    throw new Error(
      "Grant database name is not an isolated metadata recovery database",
    );
  if (!new Set(["localhost", "127.0.0.1", "::1"]).has(db.host))
    throw new Error("Grant host must be localhost");
  if (!Number.isInteger(db.port) || db.port < 1 || db.port > 65535)
    throw new Error("Grant database port is invalid");
  if (!/^\d+$/.test(db.expectedOid))
    throw new Error("Grant expected OID is missing or invalid");
  if (!db.role || !/^[a-zA-Z_][a-zA-Z0-9_$-]*$/.test(db.role))
    throw new Error("Grant database role is missing or invalid");
  if (!grant.issuedAt || !Number.isFinite(Date.parse(grant.issuedAt)))
    throw new Error("Grant issue time is missing or invalid");
  return grant as RecoveryGrant;
}

export async function loadGrant(
  path: string,
  requiredMode: GrantMode,
): Promise<RecoveryGrant> {
  if (resolve(path) !== REQUIRED_GRANT_FILE)
    throw new Error(
      `Use the root-provided grant file at ${REQUIRED_GRANT_FILE}`,
    );
  const parsed: unknown = JSON.parse(
    await readFile(REQUIRED_GRANT_FILE, "utf8"),
  );
  return validateGrantShape(parsed, requiredMode);
}

export async function verifyHarnessCheckout(
  webRoot: string,
  expectedCommit: string,
): Promise<void> {
  try {
    const { stdout: head } = await execFileAsync("git", ["rev-parse", "HEAD"], {
      cwd: webRoot,
      maxBuffer: 1024 * 1024,
    });
    if (head.trim() !== expectedCommit) throw new Error("mismatched commit");
    const { stdout: changes } = await execFileAsync(
      "git",
      ["status", "--porcelain", "--untracked-files=no"],
      { cwd: webRoot, maxBuffer: 1024 * 1024 },
    );
    if (changes.trim()) throw new Error("tracked changes");
  } catch {
    throw new Error(
      "Running tracked recovery source does not match the independently reviewed harness commit",
    );
  }
}

export function assertUrlMatchesGrant(
  rawUrl: string,
  grant: RecoveryGrant,
): URL {
  const url = assertLocalConnectionUrl(
    rawUrl,
    grant.database.name,
    grant.database.host,
    grant.database.port,
    grant.database.role,
  );
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const database = url.pathname.slice(1);
  const port = Number(url.port);
  if (
    host !== grant.database.host ||
    port !== grant.database.port ||
    database !== grant.database.name
  ) {
    throw new Error(
      "Recovery URL does not match the root grant's exact host, port and database",
    );
  }
  return url;
}

export function assertSameGrantedDatabase(
  first: RecoveryGrant,
  second: RecoveryGrant,
): void {
  const firstHashes = Object.entries(first.canonicalMigrations).sort();
  const secondHashes = Object.entries(second.canonicalMigrations).sort();
  if (
    first.sourceCommit !== second.sourceCommit ||
    first.harnessCommit !== second.harnessCommit ||
    JSON.stringify(firstHashes) !== JSON.stringify(secondHashes) ||
    first.database.host !== second.database.host ||
    first.database.port !== second.database.port ||
    first.database.name !== second.database.name ||
    first.database.expectedOid !== second.database.expectedOid ||
    first.database.role !== second.database.role
  ) {
    throw new Error(
      "Prefix replay and pull grants must identify the exact same source, hashes, database, OID and role",
    );
  }
}

export function preflightReplayAndPullGrants(
  replayValue: unknown,
  pullValue: unknown,
  rawUrl: string,
): { replay: RecoveryGrant; pull: RecoveryGrant } {
  const replay = validateGrantShape(replayValue, "prefix-replay");
  const pull = validateGrantShape(pullValue, "drizzle-pull");
  assertSameGrantedDatabase(replay, pull);
  const expectedModes = ["drizzle-pull", "prefix-replay"];
  if (
    JSON.stringify([...replay.allowedModes].sort()) !==
      JSON.stringify(expectedModes) ||
    JSON.stringify([...pull.allowedModes].sort()) !==
      JSON.stringify(expectedModes)
  ) {
    throw new Error(
      "Replay and pull grant must allow exactly prefix-replay and drizzle-pull modes",
    );
  }
  assertUrlMatchesGrant(rawUrl, replay);
  assertUrlMatchesGrant(rawUrl, pull);
  return { replay, pull };
}
