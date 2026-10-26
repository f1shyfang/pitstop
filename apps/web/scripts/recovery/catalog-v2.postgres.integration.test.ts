import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, it } from "vitest";
import {
  assertCompleteCatalogV2,
  type CompleteCatalogInventoryV2,
  captureCompleteCatalog,
} from "./catalog";
import {
  assertCompleteCatalogControlEvidence,
  CATALOG_V2_CONTROL_FIXTURE_SQL,
} from "./catalog-controls";
import {
  assertGrantStillActive,
  assertNativeOptIn,
  assertWithinBudget,
  awaitWithCancellation,
  CATALOG_V2_NATIVE_DATABASE_URL,
  CATALOG_V2_NATIVE_GRANT_FILE,
  CATALOG_V2_NATIVE_OPT_IN,
  NATIVE_BUDGETS,
  NATIVE_FIXTURE_DATABASE,
  NATIVE_FIXTURE_ROLE,
  NATIVE_FIXTURE_SERVER_VERSION_NUM,
  NativeDeadlineError,
  NativeLifecycle,
  NativeQueryStageError,
  nativeCanonicalQueryAcknowledged,
  nativeFixtureSchemaPrefix,
  nativeStatementFailureStatus,
  preflightNativeAttempt,
  triggerDefinitionHasQualifiedReferences,
} from "./catalog-v2-native-guard";
import { CANONICAL_MIGRATIONS, sha256 } from "./manifest";

const webRoot = resolve(import.meta.dirname, "../..");
const environment = {
  [CATALOG_V2_NATIVE_OPT_IN]: process.env[CATALOG_V2_NATIVE_OPT_IN],
  [CATALOG_V2_NATIVE_GRANT_FILE]: process.env[CATALOG_V2_NATIVE_GRANT_FILE],
  [CATALOG_V2_NATIVE_DATABASE_URL]: process.env[CATALOG_V2_NATIVE_DATABASE_URL],
};

type Row = Record<string, unknown>;
type CancellableQuery = Promise<Row[]> & { cancel(): void };
type ReservedSql = {
  unsafe(query: string, parameters?: unknown[]): CancellableQuery;
  release(): void;
};
type NativeClient = {
  reserve(): Promise<ReservedSql>;
  end(options?: { timeout?: number }): Promise<void>;
};
type NativeCapture = Awaited<ReturnType<typeof captureCompleteCatalog>>;

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Native fixture evidence failed: ${message}`);
}

function canonicalStatements(sql: string): string[] {
  return sql
    .split(/-->\s*statement-breakpoint\s*/g)
    .map((statement) => statement.trim())
    .filter(Boolean);
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function renderControlSql(schemaPrefix: string): string[] {
  const base = CATALOG_V2_CONTROL_FIXTURE_SQL.map((statement) =>
    statement.replaceAll("{{schema}}", schemaPrefix),
  );
  const replaceIndex = base.findIndex((statement) =>
    statement.startsWith("CREATE OR REPLACE FUNCTION "),
  );
  if (replaceIndex < 0)
    throw new Error(
      "Accepted catalog control SQL lost the body replacement control",
    );
  const replacement = base.splice(replaceIndex, 1)[0];
  const oddSchema = `${schemaPrefix}_quoted"schema`;
  const quotedSchema = quoteIdentifier(oddSchema);
  base.push(
    `CREATE TABLE "${schemaPrefix}_a"."old_new_target" (old_value text, new_value text);`,
    `CREATE FUNCTION "${schemaPrefix}_a"."old_new_control"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;`,
    `CREATE TRIGGER "old_new_when_control" BEFORE UPDATE OF new_value ON "${schemaPrefix}_a"."old_new_target" FOR EACH ROW WHEN (OLD.old_value IS DISTINCT FROM NEW.new_value) EXECUTE FUNCTION "${schemaPrefix}_a"."old_new_control"();`,
    `CREATE SCHEMA ${quotedSchema};`,
    `CREATE FUNCTION ${quotedSchema}."routine""odd"(IN first_value integer, IN second_value text DEFAULT 'fallback') RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT $1::text || $2 $$;`,
    `CREATE FUNCTION ${quotedSchema}."routine""odd"(IN first_value integer) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT $1::text $$;`,
  );
  return [...base, replacement];
}

function findRoutine(
  capture: NativeCapture,
  schema: string,
  name: string,
): Row[] {
  return capture.sections.routines.filter(
    (row) => row.schema === schema && row.name === name,
  );
}

function extensionClosureFingerprint(inventory: NativeCapture): string {
  return JSON.stringify(
    inventory.sections.extensionMembership
      .filter(
        (row) =>
          row.extension_name === "pgcrypto" || row.extension_name === "plpgsql",
      )
      .map((row) => ({
        extension_name: row.extension_name,
        extension_version: row.extension_version,
        extension_schema: row.extension_schema,
        object_class: row.object_class,
        object_oid: row.object_oid,
        object_subid: row.object_subid,
        object_schema: row.object_schema,
        object_name: row.object_name,
        object_identity: row.object_identity,
      }))
      .sort((left, right) =>
        JSON.stringify(left).localeCompare(JSON.stringify(right)),
      ),
  );
}

function requireNegativeControl(
  label: string,
  candidate: unknown,
  expectedExtensionClosure: string,
): string {
  try {
    assertCompleteCatalogV2(candidate);
    const record = candidate as CompleteCatalogInventoryV2;
    if (extensionClosureFingerprint(record) !== expectedExtensionClosure)
      throw new Error(
        "Derived extension closure differs from the actual query result",
      );
  } catch {
    return `${label}:rejected`;
  }
  throw new Error(`Native derived control unexpectedly accepted ${label}`);
}

function derivedNegativeControls(capture: NativeCapture): string[] {
  const expectedExtensionClosure = extensionClosureFingerprint(capture);
  const controls: string[] = [];
  const noMembership = structuredClone(capture) as CompleteCatalogInventoryV2;
  noMembership.sections.extensionMembership =
    noMembership.sections.extensionMembership.filter(
      (row) =>
        !(row.extension_name === "pgcrypto" && row.object_class === "pg_proc"),
    );
  controls.push(
    requireNegativeControl(
      "missing pgcrypto routine membership",
      noMembership,
      expectedExtensionClosure,
    ),
  );

  const noSection = structuredClone(capture) as unknown as Record<
    string,
    unknown
  >;
  delete (noSection.sections as Record<string, unknown>).extensionMembership;
  controls.push(
    requireNegativeControl(
      "omitted extension membership section",
      noSection,
      expectedExtensionClosure,
    ),
  );

  const wrongRoutine = structuredClone(capture) as CompleteCatalogInventoryV2;
  const pgcryptoRoutine = wrongRoutine.sections.extensionMembership.find(
    (row) =>
      row.extension_name === "pgcrypto" && row.object_class === "pg_proc",
  );
  if (!pgcryptoRoutine)
    throw new Error(
      "Native fixture did not capture pgcrypto routine membership",
    );
  pgcryptoRoutine.object_schema = "public_wrong";
  controls.push(
    requireNegativeControl(
      "wrong extension member schema",
      wrongRoutine,
      expectedExtensionClosure,
    ),
  );

  const wrongVersion = structuredClone(capture) as CompleteCatalogInventoryV2;
  const versionMember = wrongVersion.sections.extensionMembership.find(
    (row) => row.extension_name === "pgcrypto",
  );
  if (!versionMember)
    throw new Error(
      "Native fixture did not capture pgcrypto extension identity",
    );
  versionMember.extension_version = "wrong-version";
  controls.push(
    requireNegativeControl(
      "wrong extension version",
      wrongVersion,
      expectedExtensionClosure,
    ),
  );

  const unresolved = structuredClone(capture) as CompleteCatalogInventoryV2;
  const unresolvedMember = unresolved.sections.extensionMembership[0];
  if (!unresolvedMember)
    throw new Error("Native fixture extension closure is unexpectedly empty");
  unresolvedMember.object_class = "unknown_catalog_class";
  controls.push(
    requireNegativeControl(
      "unresolved dependency class and object handle",
      unresolved,
      expectedExtensionClosure,
    ),
  );

  const duplicateMembership = structuredClone(
    capture,
  ) as CompleteCatalogInventoryV2;
  duplicateMembership.sections.extensionMembership.push(
    structuredClone(duplicateMembership.sections.extensionMembership[0]),
  );
  controls.push(
    requireNegativeControl(
      "duplicate extension membership handle",
      duplicateMembership,
      expectedExtensionClosure,
    ),
  );

  const wrongTriggerJoin = structuredClone(
    capture,
  ) as CompleteCatalogInventoryV2;
  const trigger = wrongTriggerJoin.sections.triggers[0];
  if (!trigger)
    throw new Error("Native fixture has no trigger for wrong-join control");
  trigger.function_oid = "0";
  controls.push(
    requireNegativeControl(
      "wrong trigger routine join",
      wrongTriggerJoin,
      expectedExtensionClosure,
    ),
  );

  const contradictoryEvents = structuredClone(
    capture,
  ) as CompleteCatalogInventoryV2;
  const contradictoryTrigger = contradictoryEvents.sections.triggers[0];
  if (!contradictoryTrigger)
    throw new Error("Native fixture has no trigger for event control");
  contradictoryTrigger.on_update = !contradictoryTrigger.on_update;
  controls.push(
    requireNegativeControl(
      "contradictory trigger event flags",
      contradictoryEvents,
      expectedExtensionClosure,
    ),
  );

  const missingDefinition = structuredClone(
    capture,
  ) as CompleteCatalogInventoryV2;
  const ordinaryRoutine = missingDefinition.sections.routines.find(
    (row) => row.kind !== "a",
  );
  if (!ordinaryRoutine)
    throw new Error(
      "Native fixture has no ordinary routine for definition control",
    );
  ordinaryRoutine.definition = null;
  controls.push(
    requireNegativeControl(
      "missing routine definition",
      missingDefinition,
      expectedExtensionClosure,
    ),
  );
  return controls;
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, {
    mode: 0o600,
    flag: "wx",
  });
}

const optedIn = assertNativeOptIn(environment);

if (!optedIn) {
  describe.skip("native catalog V2 PostgreSQL fixture (SKIP: explicit opt-in absent)", () => {
    it("requires a private root grant and the reserved loopback fixture URL", () =>
      undefined);
  });
} else {
  describe("native catalog V2 PostgreSQL fixture", () => {
    let client: NativeClient | undefined;
    let connection: ReservedSql | undefined;
    let outputDirectory: string | undefined;
    let grant:
      | Awaited<ReturnType<typeof preflightNativeAttempt>>["grant"]
      | undefined;
    let startedAt = 0;
    let setupStartedAt = 0;
    let backendPid: string | undefined;
    let transactionStarted = false;
    let setupCompleted = false;
    let cleanupStatus = "not-started";
    let failureSummary: string | undefined;
    let cleanupStartedAt = 0;
    let cleanupDeadlineAt = 0;
    let invocationDeadlineAt = 0;
    const lifecycle = new NativeLifecycle();
    const privateDiagnostics: Array<Record<string, unknown>> = [];
    const canonicalAttempts: Array<{
      file: string;
      expectedSha256: string;
      actualSha256?: string;
      status: "reading" | "completed" | "failed" | "uncertain";
      statements: Array<{
        ordinal: number;
        status: "started" | "completed" | "failed" | "uncertain";
        startedAt: string;
        completedAt?: string;
        sqlAcknowledgedAt?: string;
        errorIndex?: number;
      }>;
    }> = [];
    const artifactFailures: string[] = [];
    const captureDigests: Record<string, string> = {};
    const captureArtifacts: Record<string, NativeCapture> = {};
    let controlAssertions: string[] = [];
    const nativeAssertions: string[] = [];
    let derivedAssertions: string[] = [];
    const phaseHistory = ["preflight"];
    let phase:
      | "preflight"
      | "connect"
      | "setup"
      | "controls"
      | "cleanup"
      | "complete" = "preflight";

    function budget(name: keyof typeof NATIVE_BUDGETS): number {
      return Math.min(
        NATIVE_BUDGETS[name],
        Number(grant?.budgets[name] ?? NATIVE_BUDGETS[name]),
      );
    }

    function privateError(
      stage: string,
      error: unknown,
    ): Record<string, unknown> {
      const value = error instanceof Error ? error : new Error(String(error));
      const rawUrl = environment[CATALOG_V2_NATIVE_DATABASE_URL] ?? "";
      const redact = (text: string | undefined) => {
        if (!text) return text;
        let safe = rawUrl
          ? text.replaceAll(rawUrl, "[redacted database URL]")
          : text;
        safe = safe.replace(
          /(postgres(?:ql)?:\/\/[^:\s/@]+:)[^@\s]*@/gi,
          "$1[redacted]@",
        );
        return safe;
      };
      const record = {
        stage,
        name: value.name,
        message: redact(value.message),
        stack: redact(value.stack),
        code: "code" in value ? String(value.code) : undefined,
        cause:
          value.cause instanceof Error
            ? {
                name: value.cause.name,
                message: redact(value.cause.message),
                stack: redact(value.cause.stack),
                code:
                  "code" in value.cause ? String(value.cause.code) : undefined,
              }
            : value.cause === undefined
              ? undefined
              : redact(String(value.cause)),
      };
      privateDiagnostics.push(record);
      return record;
    }

    function workDeadlineAt(
      phaseStarted?: number,
      phaseBudget = budget("invocationMs"),
    ): number {
      if (!grant) throw new Error("Native grant is unavailable");
      lifecycle.assertWorkAllowed();
      const deadline = Math.min(
        invocationDeadlineAt,
        Date.parse(grant.expiresAt),
        phaseStarted === undefined
          ? Number.POSITIVE_INFINITY
          : phaseStarted + phaseBudget,
      );
      if (Date.now() >= deadline) {
        lifecycle.enterTerminal("absolute work deadline expired");
        throw new NativeDeadlineError("absolute work");
      }
      return deadline;
    }

    function assertCleanupWindow(): number {
      lifecycle.assertCleanupAllowed();
      if (!grant || Date.now() >= cleanupDeadlineAt) {
        lifecycle.enterTerminal("grant cleanup deadline expired");
        throw new NativeDeadlineError("grant cleanup");
      }
      return cleanupDeadlineAt;
    }

    function cleanupStatementDeadlineAt(): number {
      return Math.min(
        assertCleanupWindow(),
        Date.now() + budget("statementMs"),
      );
    }

    function beginCleanupWindow(): number {
      if (!grant) throw new Error("Native grant is unavailable for cleanup");
      if (cleanupStartedAt === 0) {
        cleanupStartedAt = Date.now();
        cleanupDeadlineAt = Math.min(
          cleanupStartedAt + budget("cleanupMs"),
          Date.parse(grant.cleanupExpiresAt),
        );
        lifecycle.beginCleanup({
          startedAt: cleanupStartedAt,
          budgetMs: budget("cleanupMs"),
          grantCleanupExpiresAt: Date.parse(grant.cleanupExpiresAt),
        });
      }
      return assertCleanupWindow();
    }

    let transportClose: Promise<void> | undefined;
    async function closeTransport(deadlineAt: number): Promise<void> {
      if (transportClose) return transportClose;
      transportClose = (async () => {
        if (cleanupStartedAt > 0) assertCleanupWindow();
        if (!client) {
          lifecycle.markClosed();
          connection = undefined;
          return;
        }
        const closing = client.end({ timeout: 0 });
        try {
          await awaitWithCancellation({
            operation: closing,
            deadlineAt,
            stage: "transport-close",
            cancel: () => undefined,
            onDeadline: () =>
              lifecycle.enterTerminal("transport close deadline expired"),
            cancellationGraceMs: 0,
            onUnsettled: async () => undefined,
          });
          connection = undefined;
          lifecycle.markClosed();
        } catch (error) {
          cleanupStatus = "uncertain-HOLD-transport-close-unconfirmed";
          privateError("transport-close", error);
          throw error;
        }
      })();
      return transportClose;
    }

    async function reserveSession(deadlineAt: number): Promise<ReservedSql> {
      if (!client) throw new Error("PostgreSQL client is unavailable");
      const pending = client.reserve();
      return await awaitWithCancellation({
        operation: pending,
        deadlineAt,
        stage: "connect-and-reserve",
        cancel: () => {
          lifecycle.enterTerminal("connect deadline expired");
          try {
            beginCleanupWindow();
            void closeTransport(cleanupDeadlineAt).catch((error: unknown) => {
              privateError("connect-timeout-close", error);
            });
          } catch (error) {
            privateError("connect-timeout-close", error);
          }
        },
        onDeadline: () => lifecycle.enterTerminal("connect deadline expired"),
        cancellationGraceMs: Math.min(1_000, budget("cleanupMs")),
        onUnsettled: async () => {
          cleanupStatus = "uncertain-HOLD-connect-cancellation-unconfirmed";
          try {
            beginCleanupWindow();
            await closeTransport(cleanupDeadlineAt);
          } catch (error) {
            privateError("connect-timeout-close", error);
          }
        },
      });
    }

    async function executeSql(
      query: string,
      parameters: unknown[],
      stage: string,
      mode: "work" | "cleanup",
      deadlineAt: number,
    ): Promise<Row[]> {
      if (mode === "work") lifecycle.assertWorkAllowed();
      else lifecycle.assertCleanupAllowed();
      if (!connection)
        throw new Error("Reserved PostgreSQL session is unavailable");
      if (Date.now() >= deadlineAt) {
        lifecycle.enterTerminal(`${stage} deadline expired before query`);
        throw new NativeDeadlineError(stage);
      }
      const pending = connection.unsafe(query, parameters);
      try {
        return await awaitWithCancellation({
          operation: pending,
          deadlineAt,
          stage,
          cancel: () => pending.cancel(),
          onDeadline: () => {
            lifecycle.enterTerminal(`${stage} absolute deadline expired`);
            failureSummary ??= `Native fixture stopped at the ${stage} deadline; see private diagnostics`;
          },
          cancellationGraceMs: Math.min(1_000, budget("cleanupMs")),
          onUnsettled: async () => {
            cleanupStatus = "uncertain-HOLD-query-cancellation-unconfirmed";
            try {
              beginCleanupWindow();
              await closeTransport(cleanupDeadlineAt);
            } catch {
              cleanupStatus = "uncertain-HOLD-transport-close-unconfirmed";
            }
          },
        });
      } catch (error) {
        if (!lifecycle.terminal) lifecycle.enterTerminal(`${stage} failed`);
        privateError(stage, error);
        failureSummary ??= `Native fixture failed during ${stage}; see private diagnostics`;
        throw error;
      }
    }

    async function assertPid(
      stage: string,
      mode: "work" | "cleanup",
      deadlineAt: number,
    ): Promise<string> {
      const rows = await executeSql(
        "SELECT pg_backend_pid()::text AS pid",
        [],
        `${stage}:backend-pid`,
        mode,
        deadlineAt,
      );
      const observed = String(rows[0]?.pid ?? "");
      if (!observed)
        throw new Error(`Could not observe backend PID at ${stage}`);
      if (backendPid && observed !== backendPid) {
        lifecycle.enterTerminal("reserved backend PID changed");
        throw new Error(
          `Reserved backend PID changed at ${stage}; transaction continuity is lost`,
        );
      }
      backendPid ??= observed;
      return observed;
    }

    async function run(
      query: string,
      parameters: unknown[] = [],
      stage = "query",
      phaseStarted?: number,
      phaseBudget: number = NATIVE_BUDGETS.invocationMs,
      mode: "work" | "cleanup" = "work",
      onQueryAcknowledged?: () => void,
    ): Promise<Row[]> {
      const absoluteDeadline =
        mode === "work"
          ? Math.min(
              workDeadlineAt(phaseStarted, phaseBudget),
              Date.now() + budget("statementMs"),
            )
          : cleanupStatementDeadlineAt();
      const remaining = Math.max(1, Math.floor(absoluteDeadline - Date.now()));
      try {
        await executeSql(
          `SET statement_timeout = ${remaining}`,
          [],
          `${stage}:statement-timeout`,
          mode,
          absoluteDeadline,
        );
      } catch (error) {
        throw new NativeQueryStageError(`${stage}:statement-timeout`, error);
      }
      let rows: Row[];
      try {
        rows = await executeSql(
          query,
          parameters,
          stage,
          mode,
          absoluteDeadline,
        );
      } catch (error) {
        throw new NativeQueryStageError(stage, error);
      }
      onQueryAcknowledged?.();
      try {
        await assertPid(stage, mode, absoluteDeadline);
      } catch (error) {
        throw new NativeQueryStageError(`${stage}:backend-pid`, error);
      }
      if (mode === "work") workDeadlineAt(phaseStarted, phaseBudget);
      else assertCleanupWindow();
      return rows;
    }

    async function capture(
      stage: string,
      phaseStarted?: number,
      phaseBudget: number = NATIVE_BUDGETS.invocationMs,
      mode: "work" | "cleanup" = "work",
    ): Promise<NativeCapture> {
      const deadlineAt =
        mode === "work"
          ? workDeadlineAt(phaseStarted, phaseBudget)
          : assertCleanupWindow();
      const before = await assertPid(
        `${stage}:before-capture`,
        mode,
        Math.min(deadlineAt, Date.now() + budget("statementMs")),
      );
      const inventory = await captureCompleteCatalog(
        async (query, parameters = []) => {
          return run(
            query,
            parameters,
            `${stage}:catalog-query`,
            phaseStarted,
            phaseBudget,
            mode,
          );
        },
      );
      const after = await assertPid(
        `${stage}:after-capture`,
        mode,
        Math.min(deadlineAt, Date.now() + budget("statementMs")),
      );
      assert(before === after, `${stage} capture stayed on one backend`);
      assertCompleteCatalogV2(inventory);
      captureArtifacts[stage] = inventory;
      return inventory;
    }

    async function assertNativeTriggerProjection(
      trigger: NativeCapture["sections"]["triggers"][number] | undefined,
      schema: string,
      table: string,
      name: string,
      expectedUpdateColumns: string[],
      whenColumns: string[],
      phaseStarted: number,
      phaseBudget: number,
    ): Promise<void> {
      assert(Boolean(trigger), `trigger ${schema}.${table}.${name} exists`);
      const directRows = await run(
        `SELECT t.tgqual::text AS when_expression_raw,
                pg_get_triggerdef(t.oid, true) AS definition,
                ARRAY(
                  SELECT a.attname
                    FROM unnest(t.tgattr::smallint[]) WITH ORDINALITY AS attr(attnum, ordinality)
                    JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = attr.attnum
                   ORDER BY attr.ordinality
                ) AS update_of_columns
           FROM pg_trigger t
           JOIN pg_class c ON c.oid=t.tgrelid
           JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname=$1 AND c.relname=$2 AND t.tgname=$3`,
        [schema, table, name],
        `trigger-projection:${name}`,
        phaseStarted,
        phaseBudget,
      );
      const direct = directRows[0];
      assert(
        directRows.length === 1,
        "independent trigger catalog query returned exactly one row",
      );
      assert(
        typeof direct?.when_expression_raw === "string" &&
          direct.when_expression_raw === trigger?.when_expression_raw,
        "captured raw tgqual exactly matches an independent pg_trigger.tgqual::text query",
      );
      assert(
        direct?.definition === trigger?.definition,
        "captured trigger definition exactly matches independent pg_get_triggerdef",
      );
      assert(
        JSON.stringify(direct?.update_of_columns) ===
          JSON.stringify(trigger?.update_of_columns),
        "captured UPDATE OF columns exactly match independent pg_attribute join",
      );
      assert(
        JSON.stringify(trigger?.update_of_columns) ===
          JSON.stringify(expectedUpdateColumns),
        "actual trigger has the expected ordered UPDATE OF column set",
      );
      const definition = String(direct?.definition ?? "");
      assert(
        triggerDefinitionHasQualifiedReferences(definition, whenColumns),
        "pg_get_triggerdef retains the exact qualified OLD and NEW references",
      );
      assert(
        typeof direct?.when_expression_raw === "string" &&
          direct.when_expression_raw.length > 0,
        "raw tgqual is retained as PostgreSQL's internal expression text",
      );
    }

    async function attestTarget(): Promise<void> {
      const rows = await run(
        `SELECT current_database() AS database_name,
                d.oid::text AS database_oid,
                pg_get_userbyid(d.datdba) AS database_owner,
                session_user AS session_user,
                current_user AS current_user,
                current_setting('server_version_num')::integer AS server_version_num,
                inet_server_addr()::text AS server_address,
                inet_server_port() AS server_port,
                pg_postmaster_start_time()::text AS postmaster_start,
                pg_backend_pid()::text AS backend_pid
           FROM pg_database d
          WHERE d.datname = current_database()`,
        [],
        "initial-attestation",
      );
      const observed = rows[0];
      assert(Boolean(observed), "database identity query returned one row");
      assert(
        observed?.database_name === NATIVE_FIXTURE_DATABASE,
        "exact reserved database name",
      );
      assert(
        String(observed?.database_oid) === grant?.target.expectedOid,
        "root-attested database OID",
      );
      assert(
        observed?.database_owner === NATIVE_FIXTURE_ROLE,
        "database owner matches the fixture role",
      );
      assert(
        observed?.session_user === NATIVE_FIXTURE_ROLE &&
          observed?.current_user === NATIVE_FIXTURE_ROLE,
        "session and effective role match",
      );
      assert(
        Number(observed?.server_version_num) ===
          NATIVE_FIXTURE_SERVER_VERSION_NUM,
        "PostgreSQL 18.6 server version",
      );
      assert(
        String(observed?.server_address) ===
          grant?.target.observedServerAddress,
        "root-attested server address",
      );
      assert(
        Number(observed?.server_port) === grant?.target.observedServerPort,
        "root-attested server port",
      );
      assert(
        Date.parse(String(observed?.postmaster_start)) ===
          Date.parse(grant?.target.postmasterStart ?? ""),
        "root-attested postmaster start",
      );
      assert(
        String(observed?.backend_pid) === backendPid,
        "attestation backend PID continuity",
      );

      const state = await run(
        `SELECT
           (SELECT count(*) FROM pg_namespace n WHERE n.nspname NOT IN ('pg_catalog','information_schema','public') AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%') AS extra_schemas,
           (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%' AND c.relkind IN ('r','p','v','m','S','f')) AS user_relations,
           (SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%' AND t.typtype IN ('d','e','r','m')) AS user_types,
           (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE NOT t.tgisinternal AND n.nspname NOT IN ('pg_catalog','information_schema')) AS user_triggers,
           (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%') AS user_routines,
           (SELECT count(*) FROM pg_extension e WHERE e.extname <> 'plpgsql') AS extra_extensions`,
        [],
        "initial-empty-state",
      );
      assert(
        [
          "extra_schemas",
          "user_relations",
          "user_types",
          "user_triggers",
          "user_routines",
          "extra_extensions",
        ].every((key) => Number(state[0]?.[key]) === 0),
        "fixture database contains only default empty-database objects and plpgsql",
      );
    }

    async function executeCanonicalSetup(): Promise<void> {
      const phaseStarted = Date.now();
      setupStartedAt = phaseStarted;
      for (const [file, expectedHash] of CANONICAL_MIGRATIONS) {
        const attempt: (typeof canonicalAttempts)[number] = {
          file,
          expectedSha256: expectedHash,
          status: "reading",
          statements: [],
        };
        canonicalAttempts.push(attempt);
        try {
          assertGrantStillActive(grant as NonNullable<typeof grant>);
          assertWithinBudget(phaseStarted, budget("setupMs"));
          const sql = await readFile(resolve(webRoot, "drizzle", file), "utf8");
          const actualHash = sha256(sql);
          attempt.actualSha256 = actualHash;
          if (actualHash !== expectedHash)
            throw new Error(`Canonical input hash mismatch for ${file}`);
          const statements = canonicalStatements(sql);
          for (let index = 0; index < statements.length; index += 1) {
            assertGrantStillActive(grant as NonNullable<typeof grant>);
            assertWithinBudget(phaseStarted, budget("setupMs"));
            const statementAttempt: (typeof attempt.statements)[number] = {
              ordinal: index + 1,
              status: "started",
              startedAt: new Date().toISOString(),
            };
            attempt.statements.push(statementAttempt);
            const canonicalQueryStage = `canonical-${file}-${index + 1}`;
            let sqlAcknowledgedStage: string | undefined;
            try {
              await run(
                statements[index],
                [],
                canonicalQueryStage,
                phaseStarted,
                budget("setupMs"),
                "work",
                () => {
                  sqlAcknowledgedStage = canonicalQueryStage;
                  statementAttempt.sqlAcknowledgedAt = new Date().toISOString();
                },
              );
              statementAttempt.status = "completed";
              statementAttempt.completedAt = new Date().toISOString();
            } catch (error) {
              if (
                nativeCanonicalQueryAcknowledged(error, canonicalQueryStage)
              ) {
                sqlAcknowledgedStage = canonicalQueryStage;
                statementAttempt.sqlAcknowledgedAt ??= new Date().toISOString();
              }
              statementAttempt.status = nativeStatementFailureStatus(
                error,
                sqlAcknowledgedStage,
                canonicalQueryStage,
              );
              statementAttempt.completedAt = new Date().toISOString();
              statementAttempt.errorIndex = privateDiagnostics.length - 1;
              attempt.status =
                statementAttempt.status === "uncertain"
                  ? "uncertain"
                  : "failed";
              throw error;
            }
          }
          attempt.status = "completed";
        } catch (error) {
          if (attempt.status === "reading")
            attempt.status =
              attempt.statements.length === 0 ? "failed" : "uncertain";
          privateError(`canonical-file:${file}`, error);
          throw error;
        }
      }
      setupCompleted = true;
    }

    async function assertRealExtensionClosure(
      inventory: NativeCapture,
      phaseStarted: number,
      phaseBudget: number,
    ): Promise<void> {
      const actualExtensions = await run(
        `SELECT e.extname AS extension_name, e.extversion AS extension_version,
                n.nspname AS extension_schema
           FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
          WHERE e.extname IN ('pgcrypto','plpgsql') ORDER BY e.extname`,
        [],
        "extension-identities",
        phaseStarted,
        phaseBudget,
      );
      const expectedNames = ["pgcrypto", "plpgsql"];
      assert(
        JSON.stringify(actualExtensions.map((row) => row.extension_name)) ===
          JSON.stringify(expectedNames),
        "real pgcrypto and plpgsql extensions are installed",
      );
      const pgcrypto = actualExtensions.find(
        (row) => row.extension_name === "pgcrypto",
      );
      const plpgsql = actualExtensions.find(
        (row) => row.extension_name === "plpgsql",
      );
      assert(
        pgcrypto?.extension_version === grant?.target.pgcryptoVersion,
        "pgcrypto version matches root attestation",
      );
      assert(
        plpgsql?.extension_version === grant?.target.plpgsqlVersion,
        "plpgsql version matches root attestation",
      );

      const actualMembers = await run(
        `SELECT e.extname AS extension_name, e.extversion AS extension_version,
                e_ns.nspname AS extension_schema,
                d.classid::regclass::text AS object_class, d.objid::text AS object_oid,
                d.objsubid AS object_subid
           FROM pg_depend d JOIN pg_extension e ON e.oid=d.refobjid
           JOIN pg_namespace e_ns ON e_ns.oid=e.extnamespace
          WHERE d.refclassid='pg_extension'::regclass AND d.deptype='e'
            AND e.extname IN ('pgcrypto','plpgsql')
          ORDER BY e.extname,d.classid::regclass::text,d.objid,d.objsubid`,
        [],
        "extension-membership-direct-query",
        phaseStarted,
        phaseBudget,
      );
      const digestIdentityRows = await run(
        `SELECT p.oid::text AS object_oid,
                'pg_proc'::regclass::text AS object_class,
                n.nspname AS object_schema, p.proname AS object_name,
                identified.type AS object_type,
                identified.identity AS object_identity,
                pg_get_function_identity_arguments(p.oid) AS identity_arguments
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           CROSS JOIN LATERAL pg_identify_object(
             'pg_proc'::regclass, p.oid, 0
           ) AS identified(type, schema, name, identity)
          WHERE p.oid = 'public.digest(bytea,text)'::regprocedure::oid`,
        [],
        "digest-routine-identity-control",
        phaseStarted,
        phaseBudget,
      );
      const collectedMembers = inventory.sections.extensionMembership
        .filter(
          (row) =>
            row.extension_name === "pgcrypto" ||
            row.extension_name === "plpgsql",
        )
        .map((row) => ({
          extension_name: row.extension_name,
          extension_version: row.extension_version,
          extension_schema: row.extension_schema,
          object_class: row.object_class,
          object_oid: row.object_oid,
          object_subid: row.object_subid,
        }))
        .sort((left, right) =>
          JSON.stringify(left).localeCompare(JSON.stringify(right)),
        );
      const independent = actualMembers
        .map((row) => ({
          extension_name: row.extension_name,
          extension_version: row.extension_version,
          extension_schema: row.extension_schema,
          object_class: row.object_class,
          object_oid: row.object_oid,
          object_subid: Number(row.object_subid),
        }))
        .sort((left, right) =>
          JSON.stringify(left).localeCompare(JSON.stringify(right)),
        );
      assert(
        JSON.stringify(collectedMembers) === JSON.stringify(independent),
        "complete pg_depend extension closure matches independent real query",
      );
      assert(
        collectedMembers.length > 0,
        "real extension membership closure is nonempty",
      );
      assert(
        digestIdentityRows.length === 1,
        "exact public.digest(bytea,text) regprocedure resolves to one routine",
      );
      const digestIdentity = digestIdentityRows[0];
      assert(
        digestIdentity !== undefined,
        "digest identity control returns a row",
      );
      const digestMemberRows = inventory.sections.extensionMembership.filter(
        (member) =>
          member.extension_name === "pgcrypto" &&
          member.object_oid === digestIdentity.object_oid,
      );
      assert(
        digestMemberRows.length === 1,
        "exact digest routine OID has one captured pgcrypto membership",
      );
      const digestMember = digestMemberRows[0];
      assert(
        digestMember !== undefined,
        "exact digest membership row is captured",
      );
      assert(
        digestMember.object_oid === digestIdentity.object_oid &&
          digestMember.object_class === digestIdentity.object_class &&
          digestIdentity.object_class === "pg_proc" &&
          digestMember.object_schema === digestIdentity.object_schema &&
          digestIdentity.object_schema === "public" &&
          digestMember.object_name === digestIdentity.object_name &&
          digestIdentity.object_name === "digest" &&
          digestMember.object_identity === digestIdentity.object_identity &&
          digestMember.object_type === digestIdentity.object_type,
        "captured digest member matches independent OID, class, schema, name and raw identity",
      );
      const digestRoutineRows = inventory.sections.routines.filter(
        (routine) => routine.routine_oid === digestIdentity.object_oid,
      );
      assert(
        digestRoutineRows.length === 1,
        "exact digest routine OID has one captured routine row",
      );
      const digestRoutine = digestRoutineRows[0];
      assert(
        digestRoutine !== undefined,
        "exact digest routine row is captured",
      );
      assert(
        digestRoutine.schema === digestIdentity.object_schema &&
          digestRoutine.name === digestIdentity.object_name &&
          digestRoutine.identity_arguments ===
            digestIdentity.identity_arguments &&
          digestIdentity.object_schema === "public" &&
          digestIdentity.object_name === "digest" &&
          digestIdentity.identity_arguments === "bytea, text",
        "captured digest routine has the exact independently queried signature",
      );
      for (const row of collectedMembers.filter(
        (member) => member.object_class === "pg_proc",
      )) {
        assert(
          inventory.sections.routines.some(
            (routine) => routine.routine_oid === row.object_oid,
          ),
          `extension routine ${row.object_oid} resolves into the real routine inventory`,
        );
      }
      nativeAssertions.push(
        "actual pg_depend extension membership equals independent PostgreSQL query",
        "pgcrypto and plpgsql identities, versions and schemas match root attestation",
        "all captured extension pg_proc members resolve into captured routines",
        "real pgcrypto digest(bytea,text) membership matches independent routine identity",
      );
    }

    async function runControls(): Promise<void> {
      const phaseStarted = Date.now();
      const controlBudget = budget("controlMs");
      const prefix = nativeFixtureSchemaPrefix(
        grant?.runId ?? "invalid-run-id",
      );
      const before = await capture(
        "canonical-baseline",
        phaseStarted,
        controlBudget,
      );
      assertCompleteCatalogV2(before);
      await assertRealExtensionClosure(before, phaseStarted, controlBudget);
      captureDigests.canonicalBaseline = digest(before);

      await run("BEGIN", [], "controls-begin", phaseStarted, controlBudget);
      transactionStarted = true;
      await run(
        `SET LOCAL lock_timeout = '${budget("lockMs")}ms'`,
        [],
        "controls-lock-budget",
        phaseStarted,
        controlBudget,
      );
      await run(
        "SET LOCAL statement_timeout = '15s'",
        [],
        "controls-statement-budget",
        phaseStarted,
        controlBudget,
      );

      const controls = renderControlSql(prefix);
      let initialBodyCapture: NativeCapture | undefined;
      for (const statement of controls) {
        assertGrantStillActive(grant as NonNullable<typeof grant>);
        assertWithinBudget(
          phaseStarted,
          Math.min(NATIVE_BUDGETS.controlMs, Number(grant?.budgets.controlMs)),
        );
        await run(statement, [], "control-ddl", phaseStarted, controlBudget);
        if (
          statement.startsWith(`CREATE FUNCTION "${prefix}_a"."body_control"`)
        )
          initialBodyCapture = await capture(
            "before-body-replacement",
            phaseStarted,
            controlBudget,
          );
      }
      assert(
        Boolean(initialBodyCapture),
        "real routine definition was captured before replacement",
      );
      const after = await capture(
        "control-evidence",
        phaseStarted,
        controlBudget,
      );
      assertCompleteCatalogV2(after);
      const syntheticAssertions = assertCompleteCatalogControlEvidence(
        after,
        prefix,
      );
      controlAssertions = syntheticAssertions.assertions;
      const beforeBody = findRoutine(
        initialBodyCapture as NativeCapture,
        `${prefix}_a`,
        "body_control",
      )[0];
      const afterBody = findRoutine(after, `${prefix}_a`, "body_control")[0];
      assert(
        beforeBody?.source !== afterBody?.source,
        "same-signature raw function body replacement changed the actual collected source",
      );

      const oldNew = after.sections.triggers.find(
        (row) => row.name === "old_new_when_control",
      );
      assert(
        Boolean(oldNew),
        "explicit OLD/NEW UPDATE OF trigger exists in the actual catalog",
      );
      assert(
        JSON.stringify(oldNew?.update_of_columns) ===
          JSON.stringify(["new_value"]),
        "column-scoped UPDATE trigger columns retain their order",
      );
      await assertNativeTriggerProjection(
        oldNew,
        `${prefix}_a`,
        "old_new_target",
        "old_new_when_control",
        ["new_value"],
        ["OLD.old_value", "NEW.new_value"],
        phaseStarted,
        controlBudget,
      );
      nativeAssertions.push(
        "raw tgqual exactly matches an independent catalog query; names and WHEN references are validated in pg_get_triggerdef",
        "ordered column-scoped UPDATE trigger metadata matches actual catalog rows",
      );

      const guarded = findRoutine(after, `${prefix}_a`, "guarded")[0];
      assert(
        guarded?.security_definer === true &&
          guarded?.volatility === "v" &&
          guarded?.strict === true,
        "routine execution attributes are collected from PostgreSQL",
      );
      assert(
        Array.isArray(guarded?.configuration) &&
          guarded.configuration.includes("search_path=pg_catalog"),
        "routine search_path is collected from PostgreSQL",
      );
      assert(
        after.sections.routines.some(
          (row) =>
            row.schema === `${prefix}_a` &&
            row.name === "digest" &&
            row.identity_arguments === "bytea, text",
        ),
        "user digest lookalike overload remains a routine",
      );
      assert(
        !after.sections.extensionMembership.some(
          (row) =>
            row.extension_name === "pgcrypto" &&
            row.object_schema === `${prefix}_a` &&
            row.object_name === "digest",
        ),
        "user digest lookalike is not an extension member",
      );
      const quotedName = `${prefix}_quoted"schema`;
      const quotedOverloads = findRoutine(after, quotedName, 'routine"odd');
      assert(
        quotedOverloads.length === 2,
        "quoted schema and routine identifiers retain two overloads",
      );
      const defaultOverload = quotedOverloads.find(
        (row) => row.default_argument_count === 1,
      );
      assert(
        defaultOverload?.identity_arguments ===
          "first_value integer, second_value text",
        "default-argument identity retains argument names and order",
      );
      assert(
        defaultOverload?.argument_defaults !== null,
        "default argument expression is retained",
      );
      const argumentTypes = defaultOverload?.argument_types as
        | Array<Record<string, unknown>>
        | undefined;
      assert(
        argumentTypes?.length === 2,
        "ordered argument type inventory is retained",
      );
      assert(
        argumentTypes?.[0]?.position === 1 &&
          argumentTypes[0]?.formatted === "integer" &&
          argumentTypes[0]?.argument_name === "first_value" &&
          argumentTypes[0]?.mode === "i",
        "first ordered input argument name, mode and type are retained",
      );
      assert(
        argumentTypes?.[1]?.position === 2 &&
          argumentTypes[1]?.formatted === "text" &&
          argumentTypes[1]?.argument_name === "second_value" &&
          argumentTypes[1]?.mode === "i",
        "defaulted second input argument name, mode and type are retained",
      );
      nativeAssertions.push(
        "raw routine body replacement, execution attributes and default argument overloads are captured",
        "quoted schema and routine names with overload argument order and modes are captured",
        "user digest lookalike remains outside real extension membership",
      );

      derivedAssertions = derivedNegativeControls(after);
      captureDigests.controls = digest(after);

      await run(
        `ALTER FUNCTION "${prefix}_a"."guarded"() IMMUTABLE CALLED ON NULL INPUT SECURITY INVOKER SET search_path = public`,
        [],
        "routine-attribute-mutation",
        phaseStarted,
        controlBudget,
      );
      const altered = await capture(
        "altered-routine-attributes",
        phaseStarted,
        controlBudget,
      );
      const changedGuarded = findRoutine(altered, `${prefix}_a`, "guarded")[0];
      assert(
        changedGuarded?.security_definer === false &&
          changedGuarded?.volatility === "i" &&
          changedGuarded?.strict === false,
        "routine security, volatility and strictness mutations are reflected in the actual capture",
      );
      assert(
        Array.isArray(changedGuarded?.configuration) &&
          changedGuarded.configuration.includes("search_path=public"),
        "routine search_path mutation is reflected in the actual capture",
      );
      nativeAssertions.push(
        "ALTER FUNCTION changes to security, volatility, strictness and search_path are observed",
      );
      captureDigests.alteredRoutineAttributes = digest(altered);

      await run(
        `ALTER TABLE "${prefix}_a"."trigger_target" DISABLE TRIGGER "target_capture"`,
        [],
        "trigger-mode-mutation",
        phaseStarted,
        controlBudget,
      );
      const disabled = await capture(
        "altered-trigger-mode",
        phaseStarted,
        controlBudget,
      );
      const disabledTrigger = disabled.sections.triggers.find(
        (row) => row.name === "target_capture",
      );
      assert(
        disabledTrigger?.enabled === "D",
        "trigger mode mutation is reflected in the actual capture",
      );
      nativeAssertions.push("trigger enabled mode mutation is observed");
      captureDigests.alteredTriggerMode = digest(disabled);

      await run(
        `ALTER TABLE "${prefix}_a"."trigger_target" ADD COLUMN alternate_payload text`,
        [],
        "trigger-alternate-column-addition",
        phaseStarted,
        controlBudget,
      );
      await run(
        `DROP TRIGGER "target_capture" ON "${prefix}_a"."trigger_target"`,
        [],
        "trigger-replacement-drop",
        phaseStarted,
        controlBudget,
      );
      await run(
        `CREATE TRIGGER "target_capture" BEFORE UPDATE OF alternate_payload ON "${prefix}_a"."trigger_target" FOR EACH ROW WHEN (OLD.alternate_payload IS DISTINCT FROM NEW.alternate_payload) EXECUTE FUNCTION "${prefix}_b"."same_trigger_target"()`,
        [],
        "trigger-target-and-when-mutation",
        phaseStarted,
        controlBudget,
      );
      const replaced = await capture(
        "altered-trigger-target-when-columns",
        phaseStarted,
        controlBudget,
      );
      const replacedTrigger = replaced.sections.triggers.find(
        (row) => row.name === "target_capture",
      );
      assert(
        replacedTrigger?.routine.schema === `${prefix}_b` &&
          replacedTrigger.routine.name === "same_trigger_target",
        "exact qualified trigger routine target mutation is reflected",
      );
      assert(
        JSON.stringify(replacedTrigger?.update_of_columns) ===
          JSON.stringify(["alternate_payload"]),
        "replacement trigger retains its exact column scope",
      );
      await assertNativeTriggerProjection(
        replacedTrigger,
        `${prefix}_a`,
        "trigger_target",
        "target_capture",
        ["alternate_payload"],
        ["OLD.alternate_payload", "NEW.alternate_payload"],
        phaseStarted,
        controlBudget,
      );
      nativeAssertions.push(
        "replacement target, independently verified raw tgqual, deparsed OLD/NEW references and changed UPDATE OF column are observed",
      );
      captureDigests.alteredTriggerTargetWhenColumns = digest(replaced);
    }

    async function finalizeCleanup(): Promise<void> {
      if (!grant) {
        cleanupStatus = "not-started-no-valid-grant";
        return;
      }
      phase = "cleanup";
      phaseHistory.push(phase);
      try {
        beginCleanupWindow();
      } catch (error) {
        cleanupStatus = "uncertain-HOLD-cleanup-window-expired";
        privateError("begin-cleanup", error);
        return;
      }

      if (
        connection &&
        transactionStarted &&
        cleanupStatus !== "uncertain-HOLD-query-cancellation-unconfirmed"
      ) {
        try {
          await executeSql(
            "ROLLBACK",
            [],
            "controls-rollback",
            "cleanup",
            cleanupStatementDeadlineAt(),
          );
          transactionStarted = false;
          await assertPid(
            "controls-rollback",
            "cleanup",
            cleanupStatementDeadlineAt(),
          );
          cleanupStatus = "rollback-confirmed";
          if (setupCompleted) {
            const restored = await capture(
              "restored-canonical-baseline",
              cleanupStartedAt,
              budget("cleanupMs"),
              "cleanup",
            );
            captureDigests.restoredBaseline = digest(restored);
            assert(
              captureDigests.restoredBaseline ===
                captureDigests.canonicalBaseline,
              "rollback restored the exact canonical fixture baseline",
            );
            cleanupStatus = "rollback-and-restoration-confirmed";
          }
        } catch (error) {
          cleanupStatus = "uncertain-HOLD-cleanup-incomplete";
          privateError("rollback-or-restoration", error);
          failureSummary ??=
            "Native fixture cleanup is uncertain; see private diagnostics";
        }
      } else if (
        cleanupStatus === "uncertain-HOLD-query-cancellation-unconfirmed"
      ) {
        cleanupStatus = "uncertain-HOLD-query-cancellation-unconfirmed";
      } else if (setupCompleted) {
        cleanupStatus = "uncertain-HOLD-control-transaction-was-not-proven";
      } else if (canonicalAttempts.length > 0) {
        cleanupStatus = "canonical-setup-incomplete-fixture-retained";
      } else {
        cleanupStatus = "fixture-setup-not-started";
      }

      if (
        connection &&
        cleanupStatus !== "uncertain-HOLD-query-cancellation-unconfirmed"
      ) {
        try {
          assertCleanupWindow();
          connection.release();
          connection = undefined;
        } catch (error) {
          cleanupStatus = "uncertain-HOLD-session-release-failed";
          privateError("reserved-session-release", error);
        }
      }
      if (
        client &&
        cleanupStatus !== "uncertain-HOLD-query-cancellation-unconfirmed"
      ) {
        try {
          await closeTransport(cleanupDeadlineAt);
        } catch (error) {
          cleanupStatus = "uncertain-HOLD-client-close-failed";
          privateError("client-close", error);
        }
      }
      if (
        lifecycle.terminal &&
        cleanupStatus !== "rollback-and-restoration-confirmed"
      ) {
        failureSummary ??=
          "Native fixture stopped in a terminal state; see private diagnostics";
      }
    }

    async function persistArtifacts(): Promise<void> {
      if (!outputDirectory) return;
      const artifacts: Array<[string, unknown]> = [];
      if (canonicalAttempts.length > 0)
        artifacts.push(["canonical-attempts.json", canonicalAttempts]);
      if (Object.keys(captureDigests).length > 0) {
        artifacts.push(["capture-hashes.json", captureDigests]);
        artifacts.push(["raw-catalog-captures.json", captureArtifacts]);
      }
      for (const [name, value] of artifacts)
        await writeJson(resolve(outputDirectory, name), value);
      await writeJson(resolve(outputDirectory, "private-diagnostics.json"), {
        errors: privateDiagnostics,
      });

      const pass =
        !failureSummary &&
        artifactFailures.length === 0 &&
        cleanupStatus === "rollback-and-restoration-confirmed" &&
        phaseHistory.includes("complete") &&
        !lifecycle.terminal;
      const receipt = {
        format: "slowlane.catalog-v2-native-fixture-receipt.v1",
        runId: grant?.runId ?? null,
        fixtureSourceCommit: grant?.fixtureSourceCommit ?? null,
        collectorCommit: grant?.collectorCommit ?? null,
        startedAt: startedAt > 0 ? new Date(startedAt).toISOString() : null,
        completedAt: new Date().toISOString(),
        canonicalAttemptArtifact:
          canonicalAttempts.length > 0 ? "canonical-attempts.json" : null,
        database: grant
          ? {
              host: grant.target.host,
              port: grant.target.port,
              database: grant.target.database,
              expectedOid: grant.target.expectedOid,
              role: grant.target.role,
              serverVersionNum: grant.target.serverVersionNum,
              observedServerAddress: grant.target.observedServerAddress,
              observedServerPort: grant.target.observedServerPort,
              postmasterStart: grant.target.postmasterStart,
              pgcryptoVersion: grant.target.pgcryptoVersion,
              plpgsqlVersion: grant.target.plpgsqlVersion,
            }
          : null,
        driver: "postgres@3.4.9",
        node: process.version,
        pnpm: "pnpm@12.14.0",
        backendPid,
        phases: { executed: phaseHistory, final: phase },
        budgets: grant?.budgets ?? NATIVE_BUDGETS,
        cleanupExpiresAt: grant?.cleanupExpiresAt ?? null,
        artifactFailures,
        captureSha256: captureDigests,
        controlAssertions,
        controlAssertionsArePureHelperChecks: true,
        nativeAssertions,
        derivedAssertions,
        setupCompleted,
        cleanupStatus,
        terminal: lifecycle.terminal,
        terminalReason: lifecycle.reason,
        nativeFixtureOnly: true,
        noAdmission: true,
        noGeneration: true,
        noRegisteredExecution: true,
        noAdoption: true,
        outcome: pass ? "PASS" : "FAIL_OR_HOLD",
        failureSummary,
      };
      try {
        await writeJson(resolve(outputDirectory, "receipt.json"), receipt);
      } catch (error) {
        privateError("pass-receipt-write", error);
        throw new Error(
          "Native fixture receipt write failed; no success receipt was created",
          { cause: error },
        );
      }
      if (!pass)
        throw new Error(
          failureSummary ?? `Native fixture ended in ${cleanupStatus}`,
        );
    }

    it("captures canonical fixture catalogs and real PostgreSQL control behavior", async () => {
      startedAt = Date.now();
      invocationDeadlineAt = startedAt + NATIVE_BUDGETS.invocationMs;
      let testFailure: unknown;
      try {
        const preflight = await preflightNativeAttempt({
          webRoot,
          environment,
          expectedFixtureCommit: (await import("node:child_process"))
            .execFileSync("git", ["rev-parse", "HEAD"], {
              cwd: resolve(webRoot, "../.."),
              encoding: "utf8",
            })
            .trim(),
        });
        grant = preflight.grant;
        invocationDeadlineAt = Math.min(
          startedAt + budget("invocationMs"),
          Date.parse(grant.expiresAt),
        );
        outputDirectory = preflight.outputDirectory;
        await mkdir(outputDirectory, { recursive: false, mode: 0o700 });
        phase = "connect";
        phaseHistory.push(phase);

        const postgresModule = await import("postgres");
        const postgres = postgresModule.default;
        client = postgres(preflight.connection.rawUrl, {
          max: 1,
          prepare: false,
          connect_timeout: budget("connectMs") / 1000,
          idle_timeout: 0,
          max_lifetime: 0,
        }) as unknown as NativeClient;
        connection = await reserveSession(
          Math.min(
            invocationDeadlineAt,
            Date.now() + budget("connectMs"),
            Date.parse(grant.expiresAt),
          ),
        );
        await run(
          `SET lock_timeout = '${budget("lockMs")}ms'`,
          [],
          "connection-lock-budget",
        );
        await assertPid("connection-attestation", "work", workDeadlineAt());
        phase = "setup";
        phaseHistory.push(phase);
        await attestTarget();
        await executeCanonicalSetup();
        const setup = await capture(
          "post-canonical-setup",
          setupStartedAt,
          budget("setupMs"),
        );
        assertCompleteCatalogV2(setup);
        captureDigests.postCanonicalSetup = digest(setup);

        phase = "controls";
        phaseHistory.push(phase);
        await runControls();
        phase = "complete";
        phaseHistory.push(phase);
      } catch (error) {
        lifecycle.enterTerminal(`native fixture failed during ${phase}`);
        privateError(`native-run:${phase}`, error);
        failureSummary ??= `Native fixture failed during ${phase}; see private diagnostics`;
        testFailure = error;
      }
      await finalizeCleanup();
      await persistArtifacts();
      if (testFailure)
        throw new Error(
          failureSummary ?? "Native fixture failed; see private diagnostics",
        );
    }, 270_000);
  });
}
