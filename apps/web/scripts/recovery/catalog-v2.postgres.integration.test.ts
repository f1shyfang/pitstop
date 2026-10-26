import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterAll, describe, it } from "vitest";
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
  CATALOG_V2_NATIVE_DATABASE_URL,
  CATALOG_V2_NATIVE_GRANT_FILE,
  CATALOG_V2_NATIVE_OPT_IN,
  NATIVE_BUDGETS,
  NATIVE_FIXTURE_DATABASE,
  NATIVE_FIXTURE_ROLE,
  NATIVE_FIXTURE_SERVER_VERSION_NUM,
  preflightNativeAttempt,
} from "./catalog-v2-native-guard";
import { CANONICAL_MIGRATIONS, sha256 } from "./manifest";

const webRoot = resolve(import.meta.dirname, "../..");
const environment = {
  [CATALOG_V2_NATIVE_OPT_IN]: process.env[CATALOG_V2_NATIVE_OPT_IN],
  [CATALOG_V2_NATIVE_GRANT_FILE]: process.env[CATALOG_V2_NATIVE_GRANT_FILE],
  [CATALOG_V2_NATIVE_DATABASE_URL]: process.env[CATALOG_V2_NATIVE_DATABASE_URL],
};

type Row = Record<string, unknown>;
type ReservedSql = {
  unsafe(query: string, parameters?: unknown[]): Promise<Row[]>;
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

function runIdSchemaPrefix(runId: string): string {
  return `native_${runId.replace(/-/g, "_")}`;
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
    let failure: string | undefined;
    const migrationReceipts: Array<{
      file: string;
      sha256: string;
      statements: number;
    }> = [];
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

    async function raw(
      query: string,
      parameters: unknown[] = [],
    ): Promise<Row[]> {
      if (!connection)
        throw new Error("Reserved PostgreSQL session is unavailable");
      return connection.unsafe(query, parameters);
    }

    async function assertPid(stage: string): Promise<string> {
      const rows = await raw("SELECT pg_backend_pid()::text AS pid");
      const observed = String(rows[0]?.pid ?? "");
      if (!observed)
        throw new Error(`Could not observe backend PID at ${stage}`);
      if (backendPid && observed !== backendPid)
        throw new Error(
          `Reserved backend PID changed at ${stage}; transaction continuity is lost`,
        );
      backendPid ??= observed;
      return observed;
    }

    async function run(
      query: string,
      parameters: unknown[] = [],
      stage = "query",
      phaseStarted?: number,
      phaseBudget: number = NATIVE_BUDGETS.invocationMs,
    ): Promise<Row[]> {
      assertGrantStillActive(grant as NonNullable<typeof grant>);
      const now = Date.now();
      const remaining = Math.min(
        budget("statementMs"),
        Date.parse((grant as NonNullable<typeof grant>).expiresAt) - now,
        budget("invocationMs") - (now - startedAt),
        phaseStarted === undefined
          ? Number.POSITIVE_INFINITY
          : phaseBudget - (now - phaseStarted),
      );
      if (remaining < 1)
        throw new Error(`Native fixture budget expired before ${stage}`);
      await raw(`SET statement_timeout = ${Math.floor(remaining)}`);
      const rows = await raw(query, parameters);
      await assertPid(stage);
      assertGrantStillActive(grant as NonNullable<typeof grant>);
      assertWithinBudget(startedAt, budget("invocationMs"));
      if (phaseStarted !== undefined)
        assertWithinBudget(phaseStarted, phaseBudget);
      return rows;
    }

    async function capture(
      stage: string,
      phaseStarted?: number,
      phaseBudget: number = NATIVE_BUDGETS.invocationMs,
    ): Promise<NativeCapture> {
      const before = await assertPid(`${stage}:before-capture`);
      const inventory = await captureCompleteCatalog(
        async (query, parameters = []) => {
          assertGrantStillActive(grant as NonNullable<typeof grant>);
          assertWithinBudget(startedAt, budget("invocationMs"));
          if (phaseStarted !== undefined)
            assertWithinBudget(phaseStarted, phaseBudget);
          return run(
            query,
            parameters,
            `${stage}:catalog-query`,
            phaseStarted,
            phaseBudget,
          );
        },
      );
      const after = await assertPid(`${stage}:after-capture`);
      assert(before === after, `${stage} capture stayed on one backend`);
      assertCompleteCatalogV2(inventory);
      captureArtifacts[stage] = inventory;
      return inventory;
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
        assertGrantStillActive(grant as NonNullable<typeof grant>);
        assertWithinBudget(phaseStarted, budget("setupMs"));
        const sql = await readFile(resolve(webRoot, "drizzle", file), "utf8");
        assert(
          sha256(sql) === expectedHash,
          `canonical SQL hash remained exact for ${file}`,
        );
        const statements = canonicalStatements(sql);
        for (let index = 0; index < statements.length; index += 1) {
          assertGrantStillActive(grant as NonNullable<typeof grant>);
          assertWithinBudget(phaseStarted, budget("setupMs"));
          await run(
            statements[index],
            [],
            `canonical-${file}-${index + 1}`,
            phaseStarted,
            budget("setupMs"),
          );
        }
        migrationReceipts.push({
          file,
          sha256: expectedHash,
          statements: statements.length,
        });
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
      assert(
        inventory.sections.extensionMembership.some(
          (member) =>
            member.extension_name === "pgcrypto" &&
            member.object_class === "pg_proc" &&
            member.object_schema === "public" &&
            member.object_name === "digest" &&
            member.object_identity === "public.digest(bytea, text)",
        ),
        "real pgcrypto digest(bytea,text) membership is captured",
      );
      nativeAssertions.push(
        "actual pg_depend extension membership equals independent PostgreSQL query",
        "pgcrypto and plpgsql identities, versions and schemas match root attestation",
        "all captured extension pg_proc members resolve into captured routines",
        "real pgcrypto digest(bytea,text) membership is present",
      );
    }

    async function runControls(): Promise<void> {
      const phaseStarted = Date.now();
      const controlBudget = budget("controlMs");
      const prefix = runIdSchemaPrefix(grant?.runId ?? "invalid");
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
      assert(
        typeof oldNew?.when_expression_raw === "string" &&
          oldNew.when_expression_raw.includes("old_value") &&
          oldNew.when_expression_raw.includes("new_value"),
        "raw tgqual retains both OLD and NEW references",
      );
      assert(
        typeof oldNew?.definition === "string" &&
          /OLD\.old_value/i.test(oldNew.definition) &&
          /NEW\.new_value/i.test(oldNew.definition),
        "pg_get_triggerdef retains both OLD and NEW references",
      );
      nativeAssertions.push(
        "raw tgqual and pg_get_triggerdef both retain OLD and NEW references",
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
        defaultOverload?.identity_arguments === "integer, text",
        "default-argument overload identity is complete and ordered",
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
      assert(
        typeof replacedTrigger?.when_expression_raw === "string" &&
          replacedTrigger.when_expression_raw.includes("alternate_payload") &&
          replacedTrigger.when_expression_raw.includes("old") &&
          replacedTrigger.when_expression_raw.includes("new"),
        "replacement raw trigger qualification captures OLD/NEW",
      );
      assert(
        typeof replacedTrigger?.definition === "string" &&
          /OLD\.alternate_payload/i.test(replacedTrigger.definition) &&
          /NEW\.alternate_payload/i.test(replacedTrigger.definition),
        "replacement deparsed definition captures OLD/NEW",
      );
      nativeAssertions.push(
        "replacement trigger target, OLD/NEW qualification and changed UPDATE OF column are observed",
      );
      captureDigests.alteredTriggerTargetWhenColumns = digest(replaced);
    }

    it("captures canonical fixture catalogs and real PostgreSQL control behavior", async () => {
      startedAt = Date.now();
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
        connection = await client.reserve();
        await raw("SET statement_timeout = '15s'");
        await run(
          `SET lock_timeout = '${budget("lockMs")}ms'`,
          [],
          "connection-lock-budget",
        );
        await run(
          "SET statement_timeout = '15s'",
          [],
          "connection-statement-budget",
        );
        await assertPid("connection-attestation");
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
      } catch {
        failure = `Native fixture failed during ${phase}; private driver diagnostics are withheld from the receipt`;
        throw new Error(failure);
      }
    }, 240_000);

    afterAll(async () => {
      const cleanupStarted = Date.now();
      phase = "cleanup";
      phaseHistory.push(phase);
      if (connection && transactionStarted) {
        try {
          await raw("ROLLBACK");
          transactionStarted = false;
          assertWithinBudget(cleanupStarted, budget("cleanupMs"));
          await raw("SET statement_timeout = '5s'");
          assertWithinBudget(cleanupStarted, budget("cleanupMs"));
          await assertPid("controls-rollback");
          assertWithinBudget(cleanupStarted, budget("cleanupMs"));
          cleanupStatus = "rollback-confirmed";
          if (setupCompleted && grant) {
            assertWithinBudget(cleanupStarted, budget("cleanupMs"));
            assertGrantStillActive(grant);
            const restored = await capture(
              "restored-canonical-baseline",
              cleanupStarted,
              budget("cleanupMs"),
            );
            captureDigests.restoredBaseline = digest(restored);
            assert(
              captureDigests.restoredBaseline ===
                captureDigests.canonicalBaseline,
              "rollback restored the exact canonical fixture baseline",
            );
            cleanupStatus = "rollback-and-restoration-confirmed";
          }
        } catch {
          cleanupStatus = "uncertain-HOLD-cleanup-incomplete";
          failure ??=
            "Native fixture cleanup is uncertain; private cleanup diagnostics are withheld from the receipt";
        }
      } else if (setupCompleted) {
        cleanupStatus = "uncertain-HOLD-transaction-was-not-proven";
      } else {
        cleanupStatus = "canonical-setup-incomplete-or-not-started";
      }
      try {
        connection?.release();
      } catch {
        cleanupStatus = "uncertain-HOLD-session-release-failed";
      }
      try {
        await client?.end({ timeout: 2 });
      } catch {
        cleanupStatus = "uncertain-HOLD-client-close-failed";
      }
      if (outputDirectory) {
        const receipt = {
          format: "slowlane.catalog-v2-native-fixture-receipt.v1",
          runId: grant?.runId ?? null,
          fixtureSourceCommit: grant?.fixtureSourceCommit ?? null,
          collectorCommit: grant?.collectorCommit ?? null,
          startedAt: startedAt > 0 ? new Date(startedAt).toISOString() : null,
          completedAt: new Date().toISOString(),
          canonicalMigrations: migrationReceipts,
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
          backendPid,
          phases: { executed: phaseHistory, final: phase },
          budgets: grant?.budgets ?? NATIVE_BUDGETS,
          captureSha256: captureDigests,
          controlAssertions,
          controlAssertionsArePureHelperChecks: true,
          nativeAssertions,
          derivedAssertions,
          setupCompleted,
          cleanupStatus,
          nativeFixtureOnly: true,
          noAdmission: true,
          noGeneration: true,
          noRegisteredExecution: true,
          noAdoption: true,
          outcome: failure
            ? "FAIL_OR_HOLD"
            : cleanupStatus === "rollback-and-restoration-confirmed"
              ? "PASS"
              : "FAIL_OR_HOLD",
          failure,
        };
        try {
          await writeJson(resolve(outputDirectory, "receipt.json"), receipt);
          if (Object.keys(captureDigests).length > 0) {
            await writeJson(
              resolve(outputDirectory, "capture-hashes.json"),
              captureDigests,
            );
            await writeJson(
              resolve(outputDirectory, "raw-catalog-captures.json"),
              captureArtifacts,
            );
          }
        } catch {
          cleanupStatus = "uncertain-HOLD-receipt-write-failed";
          failure ??=
            "Native fixture receipt write failed; private filesystem diagnostics are withheld from the receipt";
        }
      }
      if (failure || cleanupStatus !== "rollback-and-restoration-confirmed") {
        // Preserve the failed Vitest result; cleanup uncertainty is not success evidence.
        if (!failure && setupCompleted)
          throw new Error(`Native fixture ${cleanupStatus}`);
      }
    });
  });
}
