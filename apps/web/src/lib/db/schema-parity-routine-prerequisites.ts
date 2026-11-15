/** Closed SQL-only prerequisites for representable CHECK/index/default expressions. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type postgres from "postgres";

const allowed = new Map([
  ["planning_canonical_jsonb(jsonb)", "text"],
  [
    "publishing_pilot_terminal_semantics(text, text, text, uuid, text)",
    "boolean",
  ],
]);
export interface ParityRoutinePrerequisite {
  signature: string;
  definition: string;
  body: string;
  result: string;
  volatility: string;
  parallel: string;
  language: string;
  security_definer: boolean;
  configuration: string[] | null;
}
export function validateParityRoutinePrerequisites(
  routines: ParityRoutinePrerequisite[],
  expressionDependencies: string[],
) {
  for (const dependency of expressionDependencies)
    assert(
      allowed.has(dependency),
      `unhandled expression routine prerequisite: ${dependency}`,
    );
  const seen = new Set<string>();
  for (const routine of routines) {
    assert(
      allowed.has(routine.signature),
      `unhandled routine prerequisite: ${routine.signature}`,
    );
    assert(!seen.has(routine.signature), "ambiguous routine prerequisite");
    seen.add(routine.signature);
    assert.equal(
      routine.result,
      allowed.get(routine.signature),
      "routine prerequisite result type changed",
    );
    assert.equal(
      routine.volatility,
      "i",
      "routine prerequisite must remain immutable",
    );
    assert.equal(
      routine.language,
      "sql",
      "routine prerequisite language changed",
    );
    assert.equal(
      routine.security_definer,
      false,
      "routine prerequisite must not elevate privileges",
    );
  }
  for (const dependency of expressionDependencies)
    assert(
      seen.has(dependency),
      `missing expression routine prerequisite: ${dependency}`,
    );
}
export function projectParityRoutineDefinition(
  definition: string,
  source: string,
  target: string,
) {
  assert(
    /^(?:public|parity_prefix_[a-f0-9]{32})$/u.test(source),
    "unowned prerequisite source namespace",
  );
  assert(
    /^parity_model_[a-f0-9]{32}$/u.test(target),
    "prerequisites require an owned model namespace",
  );
  return definition
    .replaceAll(`"${source}".`, `"${target}".`)
    .replaceAll(`${source}.`, `"${target}".`);
}
async function readRoutines(
  client: ReturnType<typeof postgres>,
  namespace: string,
) {
  return (await client`
    SELECT p.proname||'('||oidvectortypes(p.proargtypes)||')' AS signature,
      pg_get_functiondef(p.oid) AS definition,p.prosrc AS body,pg_get_function_result(p.oid) AS result,
      p.provolatile AS volatility,p.proparallel AS parallel,l.lanname AS language,
      p.prosecdef AS security_definer,p.proconfig AS configuration
    FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.pronamespace=${namespace}::regnamespace
      AND p.proname IN ('planning_canonical_jsonb','publishing_pilot_terminal_semantics')
    ORDER BY signature`) as unknown as ParityRoutinePrerequisite[];
}
export async function copyParityRoutinePrerequisites(
  canonical: ReturnType<typeof postgres>,
  sourceNamespace: string,
  model: ReturnType<typeof postgres>,
  modelNamespace: string,
) {
  // Discover direct calls and custom operator implementations in representable
  // expressions. pg_catalog routines belong to the verified PostgreSQL runtime.
  const dependencies = await canonical`
    WITH expression_refs AS (
      SELECT d.refclassid,d.refobjid FROM pg_depend d WHERE (
        (d.classid='pg_constraint'::regclass AND d.objid IN
          (SELECT oid FROM pg_constraint WHERE connamespace=${sourceNamespace}::regnamespace)) OR
        (d.classid='pg_attrdef'::regclass AND d.objid IN
          (SELECT a.oid FROM pg_attrdef a JOIN pg_class c ON c.oid=a.adrelid WHERE c.relnamespace=${sourceNamespace}::regnamespace)) OR
        (d.classid='pg_class'::regclass AND d.objid IN
          (SELECT indexrelid FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid WHERE c.relnamespace=${sourceNamespace}::regnamespace)))
    ), routine_refs AS (
      SELECT refobjid AS oid FROM expression_refs WHERE refclassid='pg_proc'::regclass
      UNION SELECT o.oprcode::oid FROM expression_refs r JOIN pg_operator o
        ON r.refclassid='pg_operator'::regclass AND r.refobjid=o.oid
    )
    SELECT DISTINCT n.nspname AS namespace,p.proname||'('||oidvectortypes(p.proargtypes)||')' AS signature
    FROM routine_refs r JOIN pg_proc p ON p.oid=r.oid JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname<>'pg_catalog' ORDER BY signature`;
  const routines = await readRoutines(canonical, sourceNamespace);
  assert(
    dependencies.every((row) => row.namespace === sourceNamespace),
    "expression routine prerequisite belongs to an unhandled namespace",
  );
  validateParityRoutinePrerequisites(
    routines,
    dependencies.map((row) => String(row.signature)),
  );
  const [modelSchema] = await model`SELECT current_schema() AS namespace`;
  assert.equal(
    modelSchema.namespace,
    modelNamespace,
    "prerequisite parsing must use the owned model search path",
  );
  const receipts = [];
  for (const routine of routines) {
    const projected = projectParityRoutineDefinition(
      routine.definition,
      sourceNamespace,
      modelNamespace,
    );
    await model.unsafe(projected);
    receipts.push({
      ...routine,
      sha256: createHash("sha256").update(routine.definition).digest("hex"),
      bodySha256: createHash("sha256").update(routine.body).digest("hex"),
      projectedSha256: createHash("sha256").update(projected).digest("hex"),
    });
  }
  await verifyParityRoutinePrerequisites(
    canonical,
    sourceNamespace,
    model,
    modelNamespace,
  );
  return receipts;
}

export async function verifyParityRoutinePrerequisites(
  canonical: ReturnType<typeof postgres>,
  sourceNamespace: string,
  model: ReturnType<typeof postgres>,
  modelNamespace: string,
) {
  const routines = await readRoutines(canonical, sourceNamespace);
  const actual = await readRoutines(model, modelNamespace);
  const normalize = (rows: ParityRoutinePrerequisite[], namespace: string) =>
    rows.map((row) => ({
      ...row,
      definition: row.definition
        .replaceAll(`"${namespace}".`, "__parity__.")
        .replaceAll(`${namespace}.`, "__parity__."),
      body: row.body
        .replaceAll(`"${namespace}".`, "__parity__.")
        .replaceAll(`${namespace}.`, "__parity__."),
    }));
  assert.deepEqual(
    normalize(actual, modelNamespace),
    normalize(routines, sourceNamespace),
    "prerequisite routine definition/signature/volatility/configuration differs after native materialization",
  );
}
