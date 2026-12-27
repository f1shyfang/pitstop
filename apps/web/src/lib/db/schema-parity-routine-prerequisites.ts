/** EXTERNAL successor proposal. Closed representable-expression prerequisites. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type postgres from "postgres";

const profiles = new Map([
  [
    "planning_canonical_jsonb(jsonb)",
    { result: "text", language: "sql", parallel: "s", strict: false },
  ],
  [
    "publishing_pilot_terminal_semantics(text, text, text, uuid, text)",
    { result: "boolean", language: "sql", parallel: "u", strict: false },
  ],
  [
    "publishing_instagram_string_set(text[], integer, integer)",
    { result: "boolean", language: "sql", parallel: "u", strict: true },
  ],
  [
    "publishing_instagram_provider_receipt_shape(text, text, jsonb)",
    { result: "boolean", language: "plpgsql", parallel: "u", strict: false },
  ],
  [
    "publishing_instagram_exact_object(jsonb, text[])",
    { result: "boolean", language: "plpgsql", parallel: "u", strict: false },
  ],
  [
    "publishing_instagram_id_array(jsonb)",
    { result: "boolean", language: "plpgsql", parallel: "u", strict: false },
  ],
]);
const original = new Set([...profiles.keys()].slice(0, 2));
const shape = "publishing_instagram_provider_receipt_shape(text, text, jsonb)";
const shapeHelpers = [
  "publishing_instagram_exact_object(jsonb, text[])",
  "publishing_instagram_id_array(jsonb)",
];
const digestSignature = "digest(bytea, text)";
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
  strict?: boolean;
}
export interface ParityExtensionPrerequisite extends ParityRoutinePrerequisite {
  namespace: string;
  extension: string | null;
  extension_version: string | null;
  extension_namespace: string | null;
  library: string | null;
  symbol: string;
}
function closure(dependencies: string[]) {
  const required = new Set<string>();
  for (const dependency of dependencies) {
    assert(
      profiles.has(dependency),
      `unhandled expression routine prerequisite: ${dependency}`,
    );
    required.add(dependency);
    if (dependency === shape)
      for (const helper of shapeHelpers) required.add(helper);
  }
  return required;
}
export function validateParityRoutinePrerequisites(
  routines: ParityRoutinePrerequisite[],
  expressionDependencies: string[],
) {
  const required = closure(expressionDependencies),
    seen = new Set<string>();
  for (const routine of routines) {
    const profile = profiles.get(routine.signature);
    assert(profile, `unhandled routine prerequisite: ${routine.signature}`);
    assert(!seen.has(routine.signature), "ambiguous routine prerequisite");
    seen.add(routine.signature);
    assert.equal(
      routine.result,
      profile.result,
      "routine prerequisite result type changed",
    );
    assert.equal(
      routine.volatility,
      "i",
      "routine prerequisite must remain immutable",
    );
    assert.equal(
      routine.language,
      profile.language,
      "routine prerequisite language changed",
    );
    assert.equal(
      routine.parallel,
      profile.parallel,
      "routine prerequisite parallel flag changed",
    );
    assert.equal(
      routine.security_definer,
      false,
      "routine prerequisite must not elevate privileges",
    );
    assert.equal(
      routine.configuration,
      null,
      "routine prerequisite configuration changed",
    );
    if (!original.has(routine.signature) || routine.strict !== undefined)
      assert.equal(
        routine.strict,
        profile.strict,
        "routine prerequisite strictness changed",
      );
  }
  for (const dependency of required)
    assert(
      seen.has(dependency),
      `missing expression/transitive routine prerequisite: ${dependency}`,
    );
}
export function validateParityExtensionPrerequisite(
  routine: ParityExtensionPrerequisite,
  serverVersion?: string,
) {
  assert.equal(
    routine.namespace,
    "public",
    "extension routine namespace changed",
  );
  assert.equal(
    routine.signature,
    digestSignature,
    "unhandled extension routine",
  );
  assert.equal(routine.extension, "pgcrypto", "unhandled extension membership");
  assert(
    routine.extension_version === "1.3" ||
      (routine.extension_version === "1.4" &&
        /^18\d{4}$/u.test(serverVersion ?? "")),
    "extension version changed",
  );
  assert.equal(
    routine.extension_namespace,
    "public",
    "extension namespace changed",
  );
  assert.equal(routine.result, "bytea", "extension result type changed");
  assert.equal(routine.language, "c", "extension language changed");
  assert.equal(
    routine.library,
    "$libdir/pgcrypto",
    "extension library changed",
  );
  assert.equal(routine.symbol, "pg_digest", "extension symbol changed");
  assert.equal(routine.body, "pg_digest", "extension body changed");
  assert.equal(routine.volatility, "i", "extension volatility changed");
  assert.equal(routine.parallel, "s", "extension parallel flag changed");
  assert.equal(routine.strict, true, "extension strictness changed");
  assert.equal(
    routine.security_definer,
    false,
    "extension must not elevate privileges",
  );
  assert.equal(routine.configuration, null, "extension configuration changed");
}
function projectKnown(definition: string, source: string, target: string) {
  let result = definition;
  for (const signature of profiles.keys()) {
    const name = signature.slice(0, signature.indexOf("("));
    for (const prefix of [
      `"${source}".${name}`,
      `${source}.${name}`,
      `"${source}"."${name}"`,
      `${source}."${name}"`,
    ])
      result = result.replace(
        new RegExp(
          String.raw`(?<![\p{L}\p{N}_$"])${prefix.replaceAll(".", "\\.")}(?=\s*\()`,
          "gu",
        ),
        `"${target}".${name}`,
      );
  }
  return result;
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
  const headers = [...profiles.keys()].flatMap((signature) => {
    const name = signature.slice(0, signature.indexOf("("));
    return [
      `CREATE FUNCTION ${source}.${name}(`,
      `CREATE OR REPLACE FUNCTION ${source}.${name}(`,
      `CREATE OR REPLACE FUNCTION "${source}".${name}(`,
      `CREATE OR REPLACE FUNCTION "${source}"."${name}"(`,
    ];
  });
  assert(
    headers.some((header) => definition.startsWith(header)),
    "only closed custom routine definitions may be projected; C/extension functions are never copied",
  );
  return projectKnown(definition, source, target);
}
async function readRoutines(
  client: ReturnType<typeof postgres>,
  namespace: string,
) {
  const names = [...profiles.keys()].map((signature) =>
    signature.slice(0, signature.indexOf("(")),
  );
  return (await client`SELECT p.proname||'('||oidvectortypes(p.proargtypes)||')' AS signature,pg_get_functiondef(p.oid) AS definition,p.prosrc AS body,pg_get_function_result(p.oid) AS result,p.provolatile AS volatility,p.proparallel AS parallel,l.lanname AS language,p.prosecdef AS security_definer,p.proconfig AS configuration,p.proisstrict AS strict FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.pronamespace=${namespace}::regnamespace AND p.proname=ANY(${names}::text[]) ORDER BY signature`) as unknown as ParityRoutinePrerequisite[];
}
async function dependencies(
  client: ReturnType<typeof postgres>,
  namespace: string,
) {
  return (await client`WITH expression_refs AS(SELECT d.refclassid,d.refobjid FROM pg_depend d WHERE ((d.classid='pg_constraint'::regclass AND d.objid IN(SELECT oid FROM pg_constraint WHERE connamespace=${namespace}::regnamespace)) OR(d.classid='pg_attrdef'::regclass AND d.objid IN(SELECT a.oid FROM pg_attrdef a JOIN pg_class c ON c.oid=a.adrelid WHERE c.relnamespace=${namespace}::regnamespace)) OR(d.classid='pg_class'::regclass AND d.objid IN(SELECT indexrelid FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid WHERE c.relnamespace=${namespace}::regnamespace)))),routine_refs AS(SELECT refobjid AS oid FROM expression_refs WHERE refclassid='pg_proc'::regclass UNION SELECT o.oprcode::oid FROM expression_refs r JOIN pg_operator o ON r.refclassid='pg_operator'::regclass AND r.refobjid=o.oid) SELECT DISTINCT n.nspname AS namespace,p.proname||'('||oidvectortypes(p.proargtypes)||')' AS signature FROM routine_refs r JOIN pg_proc p ON p.oid=r.oid JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname<>'pg_catalog' ORDER BY signature`) as unknown as {
    namespace: string;
    signature: string;
  }[];
}
async function selectRoutines(
  client: ReturnType<typeof postgres>,
  namespace: string,
  deps: { namespace: string; signature: string }[],
) {
  const custom = deps
    .filter((row) => row.namespace === namespace && profiles.has(row.signature))
    .map((row) => row.signature);
  for (const row of deps)
    assert(
      (row.namespace === namespace && profiles.has(row.signature)) ||
        (row.namespace === "public" && row.signature === digestSignature),
      `unhandled expression routine prerequisite: ${row.namespace}.${row.signature}`,
    );
  const all = await readRoutines(client, namespace);
  validateParityRoutinePrerequisites(all, custom);
  const required = closure(custom);
  return all.filter(
    (row) => original.has(row.signature) || required.has(row.signature),
  );
}
async function readDigest(
  client: ReturnType<typeof postgres>,
  serverVersion: string,
) {
  const rows =
    await client`SELECT n.nspname AS namespace,p.proname||'('||oidvectortypes(p.proargtypes)||')' AS signature,pg_get_functiondef(p.oid) AS definition,p.prosrc AS body,p.prosrc AS symbol,p.probin AS library,pg_get_function_result(p.oid) AS result,p.provolatile AS volatility,p.proparallel AS parallel,p.proisstrict AS strict,l.lanname AS language,p.prosecdef AS security_definer,p.proconfig AS configuration,e.extname AS extension,e.extversion AS extension_version,en.nspname AS extension_namespace FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang LEFT JOIN pg_depend d ON d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.refclassid='pg_extension'::regclass AND d.deptype='e' LEFT JOIN pg_extension e ON e.oid=d.refobjid LEFT JOIN pg_namespace en ON en.oid=e.extnamespace WHERE p.oid=to_regprocedure('public.digest(bytea,text)')`;
  assert.equal(rows.length, 1, "missing or ambiguous extension routine");
  const row = rows[0] as unknown as ParityExtensionPrerequisite;
  validateParityExtensionPrerequisite(row, serverVersion);
  return row;
}
async function verifyDigest(
  source: ReturnType<typeof postgres>,
  model: ReturnType<typeof postgres>,
) {
  const identity = async (client: ReturnType<typeof postgres>) => {
    const [row] =
      await client`SELECT current_setting('server_version_num') AS version,host(inet_server_addr()) AS address,inet_server_port() AS port,extract(epoch FROM pg_postmaster_start_time())::text AS postmaster_started`;
    return row;
  };
  const server = await identity(source);
  assert.deepEqual(
    await identity(model),
    server,
    "extension proof requires the same previously allocation-verified PostgreSQL server",
  );
  const expected = await readDigest(source, server.version),
    actual = await readDigest(model, server.version);
  assert.deepEqual(
    actual,
    expected,
    "extension definition/membership/flags differ",
  );
  const known = createHash("sha256")
    .update("slowlane-parity-extension-check")
    .digest("hex");
  for (const client of [source, model]) {
    const [row] =
      await client`SELECT encode(public.digest(convert_to('slowlane-parity-extension-check','UTF8'),'sha256'),'hex') AS actual`;
    assert.equal(
      row.actual,
      known,
      "extension native digest self-test differs",
    );
  }
  return expected;
}
function normalize(rows: ParityRoutinePrerequisite[], namespace: string) {
  return rows.map((row) => ({
    ...row,
    definition: projectKnown(row.definition, namespace, "__parity__"),
    body: projectKnown(row.body, namespace, "__parity__"),
  }));
}
export async function copyParityRoutinePrerequisites(
  canonical: ReturnType<typeof postgres>,
  sourceNamespace: string,
  model: ReturnType<typeof postgres>,
  modelNamespace: string,
) {
  const deps = await dependencies(canonical, sourceNamespace),
    routines = await selectRoutines(canonical, sourceNamespace, deps);
  const [modelSchema] = await model`SELECT current_schema() AS namespace`;
  assert.equal(
    modelSchema.namespace,
    modelNamespace,
    "prerequisite parsing must use the owned model search path",
  );
  const extension = deps.some(
    (row) => row.namespace === "public" && row.signature === digestSignature,
  )
    ? await verifyDigest(canonical, model)
    : null;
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
  if (extension)
    receipts.push({
      ...extension,
      sha256: createHash("sha256").update(extension.definition).digest("hex"),
      bodySha256: createHash("sha256").update(extension.body).digest("hex"),
      projectedSha256: createHash("sha256")
        .update(extension.definition)
        .digest("hex"),
      copyMode: "verified-existing-extension-not-copied",
    });
  return receipts;
}
export function validateParityRoutineInventory(
  actual: ParityRoutinePrerequisite[],
  expected: ParityRoutinePrerequisite[],
) {
  validateParityRoutinePrerequisites(
    actual,
    expected.map((row) => row.signature),
  );
  assert.deepEqual(
    actual.map((row) => row.signature).sort(),
    expected.map((row) => row.signature).sort(),
    "unexpected or missing model prerequisite signatures",
  );
}
export async function verifyParityRoutinePrerequisites(
  canonical: ReturnType<typeof postgres>,
  sourceNamespace: string,
  model: ReturnType<typeof postgres>,
  modelNamespace: string,
) {
  const deps = await dependencies(canonical, sourceNamespace),
    routines = await selectRoutines(canonical, sourceNamespace, deps);
  const actual = await readRoutines(model, modelNamespace);
  validateParityRoutineInventory(actual, routines);
  assert.deepEqual(
    normalize(actual, modelNamespace),
    normalize(routines, sourceNamespace),
    "prerequisite routine definition/signature/volatility/configuration differs after native materialization",
  );
  if (
    deps.some(
      (row) => row.namespace === "public" && row.signature === digestSignature,
    )
  )
    await verifyDigest(canonical, model);
}
