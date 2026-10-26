import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { proposeCanonicalAdoption } from "./canonical-adoption";
import { createCanonicalCatalogBinding } from "./canonical-catalog-binding";
import type { CanonicalCliRuntime } from "./canonical-cli";
import {
  acquirePostgresJsReservedSession,
  type PostgresJsFactory,
} from "./canonical-driver";
import type { CanonicalGrant, CanonicalMode } from "./canonical-grant";
import { runCanonicalInstaller } from "./canonical-installer";
import {
  createCanonicalLedgerReaders,
  type LedgerQuery,
} from "./canonical-ledger-reader";
import { stableJson } from "./canonical-protocol";
import {
  isLoadedRuntimeEvidence,
  loadRuntimeEvidence,
  observeRuntimeSource,
  P4_SOURCE_COMMIT,
  P4_SOURCE_TREE_SHA256,
  type RuntimeBindingEnvelope,
  validateRuntimeEnvelope,
  validateRuntimeGrant,
} from "./canonical-runtime-evidence";
import { sha256 } from "./manifest";

function fail(message: string): never {
  throw new Error(`Canonical runtime unavailable: ${message}`);
}

export type RuntimePreflight = {
  repoRoot: string;
  webRoot: string;
  grantPath: string;
  grantSha256: string;
  envelopePath: string;
  envelopeSha256: string;
  now?: number;
};

export async function validateRuntimePreflight(
  input: RuntimePreflight,
): Promise<{
  grant: CanonicalGrant;
  envelope: RuntimeBindingEnvelope;
  evidence: Awaited<ReturnType<typeof loadRuntimeEvidence>>;
  grantSha256: string;
}> {
  const [grantBytes, envelopeBytes, source] = await Promise.all([
    readFile(input.grantPath, "utf8"),
    readFile(input.envelopePath, "utf8"),
    observeRuntimeSource({ cwd: input.repoRoot, webRoot: input.webRoot }),
  ]);
  if (sha256(grantBytes) !== input.grantSha256)
    fail("canonical grant bytes changed");
  if (sha256(envelopeBytes) !== input.envelopeSha256)
    fail("runtime envelope bytes changed");
  let grant: CanonicalGrant;
  let envelopeValue: unknown;
  try {
    grant = JSON.parse(grantBytes) as CanonicalGrant;
    envelopeValue = JSON.parse(envelopeBytes) as unknown;
  } catch {
    fail("grant or runtime envelope is not valid JSON");
  }
  validateRuntimeGrant(
    grant,
    input.grantSha256,
    source,
    input.now ?? Date.now(),
  );
  const envelope = validateRuntimeEnvelope(envelopeValue, {
    envelopeSha256: input.envelopeSha256,
    grantSha256: input.grantSha256,
    grant,
    source,
    now: input.now ?? Date.now(),
  });
  const evidence = await loadRuntimeEvidence({
    repoRoot: input.repoRoot,
    webRoot: input.webRoot,
    envelope,
  });
  if (!isLoadedRuntimeEvidence(evidence))
    fail("evidence bundle did not retain verified provenance");
  return { grant, envelope, evidence, grantSha256: input.grantSha256 };
}

/**
 * Runtime construction is intentionally separated from passive preflight. The
 * future native acceptance gate must provide a reviewed binding before this
 * function can expose an installer; today every available evidence bundle is
 * held unless all independent receipts are root-ratified.
 */
export async function createPreflightedRuntime(input: {
  repoRoot: string;
  webRoot: string;
  databaseUrl: string;
  preflight: Awaited<ReturnType<typeof validateRuntimePreflight>>;
  importDriver?: () => Promise<unknown>;
}): Promise<CanonicalCliRuntime> {
  const { envelope, evidence, grantSha256 } = input.preflight;
  if (evidence.missingProofs.length > 0)
    fail(evidence.missingProofs.join("; "));
  if (!input.databaseUrl)
    fail("explicit SLOWLANE_METADATA_DATABASE_URL is required");
  const sourceIdentity = async () => {
    await observeRuntimeSource({ cwd: input.repoRoot, webRoot: input.webRoot });
    return { commit: P4_SOURCE_COMMIT, treeSha256: P4_SOURCE_TREE_SHA256 };
  };
  const modeAuthority = (mode: CanonicalMode) => {
    const found = envelope.modeAuthorities.find((item) => item.mode === mode);
    if (!found || Date.parse(found.expiresAt) <= Date.now())
      fail("mode authority is absent or expired");
    return found;
  };
  const operate = async (
    mode: CanonicalMode,
    activeGrant: CanonicalGrant,
    databaseUrl: string,
  ): Promise<unknown> => {
    if (mode === "adopt")
      fail(
        "the exact adoption attestation is absent from the evidence manifest",
      );
    const source = await observeRuntimeSource({
      cwd: input.repoRoot,
      webRoot: input.webRoot,
    });
    const driver = (
      (await (input.importDriver ?? (() => import("postgres"))())) as {
        default?: PostgresJsFactory;
      }
    ).default;
    if (typeof driver !== "function")
      fail("pinned postgres-js factory is unavailable");
    const authority = modeAuthority(mode);
    const session = await acquirePostgresJsReservedSession({
      connectionString: databaseUrl,
      target: {
        role: envelope.target.role,
        databaseName: envelope.target.databaseName,
        host: `${envelope.target.clientHost}:${envelope.target.clientPort}`,
      },
      connectTimeoutMs: Math.min(
        activeGrant.budgets.connectMs,
        authority.budgets.connectMs,
      ),
      cleanupMs: Math.min(
        activeGrant.budgets.cleanupMs,
        authority.budgets.cleanupMs,
      ),
      verifiedPackageVersion: source.postgresVersion,
      factory: driver,
    });
    const readers = createCanonicalLedgerReaders({
      expectedOwner: envelope.target.databaseOwner,
    });
    const inspectionDeadline =
      performance.now() +
      Math.min(
        activeGrant.budgets.inspectionMs,
        authority.budgets.inspectionMs,
      );
    let inspectionExpired = false;
    const query: LedgerQuery = async (sql, parameters = []) => {
      const remaining = Math.floor(inspectionDeadline - performance.now());
      if (remaining <= 0) {
        inspectionExpired = true;
        session.cancelCurrent();
        throw new Error(
          "Canonical runtime HOLD: total target inspection deadline expired",
        );
      }
      const pending = session.query(sql, parameters);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          pending,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              inspectionExpired = true;
              pending.cancel?.();
              session.cancelCurrent();
              reject(
                new Error(
                  "Canonical runtime HOLD: query exceeded total target inspection deadline",
                ),
              );
            }, remaining);
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };
    try {
      const identity = await query(`
        SELECT d.oid::text AS database_oid, current_database() AS database_name,
               session_user AS session_user, current_user AS role,
               pg_get_userbyid(d.datdba) AS database_owner,
               inet_server_addr()::text AS server_address,
               inet_server_port() AS server_port,
               current_setting('server_version_num') AS server_version_num
          FROM pg_database d WHERE d.datname = current_database()
      `);
      if (identity.length !== 1)
        fail("connected target identity query returned no unique database");
      const observedTarget = {
        databaseName: identity[0].database_name,
        databaseOid: String(identity[0].database_oid),
        sessionUser: identity[0].session_user,
        role: identity[0].role,
        databaseOwner: identity[0].database_owner,
        serverAddress: identity[0].server_address,
        serverPort: Number(identity[0].server_port),
        serverVersionNum: String(identity[0].server_version_num),
      };
      const expectedTarget = {
        databaseName: envelope.target.databaseName,
        databaseOid: envelope.target.databaseOid,
        sessionUser: envelope.target.sessionUser,
        role: envelope.target.role,
        databaseOwner: envelope.target.databaseOwner,
        serverAddress: envelope.target.serverAddress,
        serverPort: envelope.target.serverPort,
        serverVersionNum: envelope.target.serverVersionNum,
      };
      if (stableJson(observedTarget) !== stableJson(expectedTarget))
        fail(
          "connected database OID, owner, role, or server endpoint differs from root envelope",
        );
      const originalLedger = await readers.readOriginalLedger(query);
      const canonicalFiles = Object.fromEntries(
        evidence.manifest.canonicalInputs
          .filter(({ path }) => /\/000[0-9]_.*\.sql$/u.test(path))
          .map(({ path, sha256: digest }) => {
            const filename = path.split("/").at(-1);
            const contents = evidence.artifacts.get(path);
            if (!filename || contents === undefined)
              fail(`verified canonical SQL input is unavailable: ${path}`);
            return [filename, { contents, sha256: digest }];
          }),
      );
      const catalog = createCanonicalCatalogBinding({
        evidence,
        envelope,
        canonicalFiles,
      });
      if (mode === "proposal") {
        const proposal = await proposeCanonicalAdoption({
          databaseIdentitySha256: envelope.target.databaseIdentitySha256,
          throughOrdinal: originalLedger.rows.length - 1,
          originalLedger,
          catalog: { binding: catalog, query },
        });
        await session.release();
        return proposal;
      }
      return await runCanonicalInstaller({
        mode,
        grant: activeGrant,
        grantExpectation: {
          grantSha256,
          sourceCommit: P4_SOURCE_COMMIT,
          sourceTreeSha256: P4_SOURCE_TREE_SHA256,
          mode,
          databaseIdentitySha256: envelope.target.databaseIdentitySha256,
          now: Date.now(),
        },
        webRoot: input.webRoot,
        installationId: randomUUID(),
        session,
        catalog,
        clock: () => performance.now(),
        budgets: {
          connectMs: Math.min(
            activeGrant.budgets.connectMs,
            authority.budgets.connectMs,
          ),
          lockMs: Math.min(
            activeGrant.budgets.lockMs,
            authority.budgets.lockMs,
          ),
          statementMs: Math.min(
            activeGrant.budgets.statementMs,
            authority.budgets.statementMs,
          ),
          inspectionMs: Math.min(
            activeGrant.budgets.inspectionMs,
            authority.budgets.inspectionMs,
          ),
          fileMs: Math.min(
            activeGrant.budgets.fileMs,
            authority.budgets.fileMs,
          ),
          runMs: Math.min(activeGrant.budgets.runMs, authority.budgets.runMs),
          cleanupMs: Math.min(
            activeGrant.budgets.cleanupMs,
            authority.budgets.cleanupMs,
          ),
          postFailureInspectionMs: activeGrant.budgets.postFailureInspectionMs,
        },
        databaseIdentitySha256: envelope.target.databaseIdentitySha256,
        readInstallationLedger: readers.readInstallationLedger,
        readOriginalLedger: readers.readOriginalLedger,
      });
    } catch (error) {
      if (inspectionExpired) await session.discard().catch(() => undefined);
      else await session.release().catch(() => undefined);
      throw error;
    }
  };
  return {
    sourceIdentity,
    proposal: ({ grant: activeGrant, databaseUrl }) =>
      operate("proposal", activeGrant, databaseUrl),
    execute: ({ mode, grant: activeGrant, databaseUrl }) =>
      operate(mode, activeGrant, databaseUrl),
  };
}

export function runtimeEnvelopeDigest(value: unknown): string {
  return sha256(stableJson(value));
}

export function runtimeCliEntrypointMatches(
  argv1: string | undefined,
  url: string,
): boolean {
  return Boolean(argv1 && pathToFileURL(argv1).href === url);
}
