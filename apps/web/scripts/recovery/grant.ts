import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { ALLOWED_RECOVERY_DATABASE_NAMES } from "./local-guard";
import { CANONICAL_MIGRATIONS, RECOVERY_SOURCE } from "./manifest";

export const REQUIRED_GRANT_FILE = "/tmp/slowlane-metadata-grant-20261026.json";
export const GRANT_MODES = [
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

export function assertUrlMatchesGrant(
  rawUrl: string,
  grant: RecoveryGrant,
): URL {
  const url = new URL(rawUrl);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  const port = Number(url.port || 5432);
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
  assertUrlMatchesGrant(rawUrl, replay);
  assertUrlMatchesGrant(rawUrl, pull);
  return { replay, pull };
}
