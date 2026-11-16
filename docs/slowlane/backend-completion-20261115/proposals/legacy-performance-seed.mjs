/** Migration preservation ONLY: illustrative pre-23 facts, not producer,
 * configuration, coverage, learning, entitlement or provider acceptance.
 * No connection is opened here. Pass the allocation-verified fixture client,
 * its random owned namespace and an actual ownerFixture identity. */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

const tables = [
  "performance_sources",
  "performance_sync_runs",
  "performance_metric_revisions",
  "performance_metric_heads",
  "performance_coverage_segments",
  "performance_sync_coverage_staging",
  "performance_learnings",
];
const additions = {
  performance_sources: [
    "metrics_configuration_version",
    "current_metrics_configuration_revision",
  ],
  performance_sync_runs: [
    "configuration_revision",
    "upstream_binding_revision",
  ],
  performance_metric_revisions: ["configuration_revision", "sync_run_id"],
  performance_coverage_segments: ["configuration_revision", "sync_run_id"],
  performance_sync_coverage_staging: ["configuration_revision"],
};
const digest = (text) => createHash("sha256").update(text).digest("hex");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const relation = (namespace, table) => `"${namespace}"."${table}"`;
async function owned(client, namespace, workspaceId) {
  assert(
    /^research_foundation_[0-9a-f]{32}$/u.test(namespace),
    "exact owned research fixture namespace required",
  );
  assert(uuid.test(workspaceId), "workspace UUID required");
  const [identity] =
    await client`SELECT current_database() AS database,current_schema() AS namespace,host(inet_server_addr()) AS address`;
  assert(
    /^test_[a-z0-9_]+$/iu.test(identity.database),
    "test_ database required",
  );
  assert.equal(identity.address, "127.0.0.1");
  assert.equal(identity.namespace, namespace);
  for (const table of tables) {
    const [found] =
      await client`SELECT to_regclass(${namespace + "." + table})::text AS relation`;
    assert(
      found.relation,
      "target must already exist in owned namespace; no public fallback",
    );
  }
}
async function columnNames(client, namespace, table) {
  return (
    await client`SELECT a.attname AS name FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=${namespace} AND c.relname=${table} AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`
  ).map((r) => r.name);
}
export async function seedLegacyPerformance(
  client,
  { namespace, workspaceId, actorId },
) {
  await owned(client, namespace, workspaceId);
  assert(uuid.test(actorId), "actual owner UUID required");
  for (const [table, added] of Object.entries(additions)) {
    const columns = await columnNames(client, namespace, table);
    assert(
      added.every((column) => !columns.includes(column)),
      "seed must precede migration23; do not fabricate legacy configuration",
    );
  }
  const ids = Object.fromEntries(
    [
      "source",
      "completedRun",
      "runningRun",
      "revision",
      "coverage",
      "learning",
    ].map((key) => [key, randomUUID()]),
  );
  const start = "2026-10-01T00:00:00.123456Z",
    end = "2026-10-02T00:00:00.123456Z",
    nextEnd = "2026-10-03T00:00:00.123456Z";
  const definition = "legacy-preservation-v1",
    logicalKey = "legacy-preservation:views:day",
    dimensionsHash = digest("{}");
  await client.begin(async (tx) => {
    await owned(tx, namespace, workspaceId);
    const owners = await tx.unsafe(
      `SELECT w.id FROM ${relation(namespace, "identity_workspaces")} w JOIN ${relation(namespace, "identity_memberships")} m ON m.workspace_id=w.id AND m.user_id=w.owner_user_id WHERE w.id=$1::uuid AND w.owner_user_id=$2::uuid`,
      [workspaceId, actorId],
    );
    assert.equal(
      owners.length,
      1,
      "genuine owner workspace and membership required",
    );
    await tx.unsafe(
      `INSERT INTO ${relation(namespace, "performance_sources")}(id,workspace_id,source_key,provider,upstream_account_id,token_namespace_id,fetch_generation,state,metric_definition_version,capabilities,created_at,updated_at) VALUES($1::uuid,$2::uuid,$3,'youtube',NULL,NULL,7,'active',$4,$5::jsonb,$6::timestamptz,$6::timestamptz)`,
      [
        ids.source,
        workspaceId,
        "legacy-preservation:" + ids.source,
        definition,
        JSON.stringify({ metrics: ["views"], filters: [] }),
        start,
      ],
    );
    for (const [id, key, from, to, status, fence, lease, cursor] of [
      [
        ids.completedRun,
        "legacy-completed",
        start,
        end,
        "succeeded",
        2,
        null,
        null,
      ],
      [
        ids.runningRun,
        "legacy-running",
        end,
        nextEnd,
        "running",
        3,
        "2099-01-01T00:00:00.654321Z",
        JSON.stringify({ value: "legacy-page-2" }),
      ],
    ])
      await tx.unsafe(
        `INSERT INTO ${relation(namespace, "performance_sync_runs")}(id,workspace_id,source_id,request_key,initiator_user_id,range_start,range_end,status,attempt,lease_fence,fetch_generation,lease_until,cursor,created_at,updated_at) VALUES($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::timestamptz,$7::timestamptz,$8,1,$9,7,$10::timestamptz,$11::jsonb,$12::timestamptz,$12::timestamptz)`,
        [
          id,
          workspaceId,
          ids.source,
          key,
          actorId,
          from,
          to,
          status,
          fence,
          lease,
          cursor,
          start,
        ],
      );
    await tx.unsafe(
      `INSERT INTO ${relation(namespace, "performance_metric_revisions")}(id,workspace_id,source_id,logical_key,revision_key,revision_order,payload_hash,metric,definition_version,interval_start,interval_end,observation_kind,counter_epoch,value,amount_minor,currency,dimensions,provider_as_of,received_at,created_at) VALUES($1::uuid,$2::uuid,$3::uuid,$4,'legacy-r7',7,$5,'views',$6,$7::timestamptz,$8::timestamptz,'interval',NULL,9223372036854770000,NULL,NULL,'{}'::jsonb,$8::timestamptz,$8::timestamptz,$7::timestamptz)`,
      [
        ids.revision,
        workspaceId,
        ids.source,
        logicalKey,
        digest(
          "illustrative migration preservation payload; not producer evidence",
        ),
        definition,
        start,
        end,
      ],
    );
    await tx.unsafe(
      `INSERT INTO ${relation(namespace, "performance_metric_heads")}(workspace_id,source_id,logical_key,revision_id,revision_order,updated_at) VALUES($1::uuid,$2::uuid,$3,$4::uuid,7,$5::timestamptz)`,
      [workspaceId, ids.source, logicalKey, ids.revision, end],
    );
    await tx.unsafe(
      `INSERT INTO ${relation(namespace, "performance_coverage_segments")}(id,workspace_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end,revision_epoch,verified_at,complete,baseline_available,created_at) VALUES($1::uuid,$2::uuid,$3::uuid,'views',$4,$5,$6::timestamptz,$7::timestamptz,7,$7::timestamptz,true,true,$6::timestamptz)`,
      [
        ids.coverage,
        workspaceId,
        ids.source,
        definition,
        dimensionsHash,
        start,
        end,
      ],
    );
    await tx.unsafe(
      `INSERT INTO ${relation(namespace, "performance_sync_coverage_staging")}(workspace_id,run_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end,complete,baseline_available,verified_at,received_at) VALUES($1::uuid,$2::uuid,$3::uuid,'views',$4,$5,$6::timestamptz,$7::timestamptz,false,true,$6::timestamptz,$6::timestamptz)`,
      [
        workspaceId,
        ids.runningRun,
        ids.source,
        definition,
        dimensionsHash,
        end,
        nextEnd,
      ],
    );
    await tx.unsafe(
      `INSERT INTO ${relation(namespace, "performance_learnings")}(id,workspace_id,canonical_query,policy_version,evidence_revision_ids,evidence_hash,numerator,denominator,status,computed_at,evidence_epoch,created_at,updated_at) VALUES($1::uuid,$2::uuid,$3::jsonb,'legacy-fixture-only',ARRAY[$4::uuid],$5,3,11,'ready',$6::timestamptz,2,$6::timestamptz,$6::timestamptz)`,
      [
        ids.learning,
        workspaceId,
        JSON.stringify({
          purpose: "migration preservation only",
          sourceId: ids.source,
          from: start,
          to: end,
        }),
        ids.revision,
        digest("illustrative learning; not produced or accepted"),
        end,
      ],
    );
  });
  const before = await captureLegacyPerformance(client, {
    namespace,
    workspaceId,
  });
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(before).map(([table, row]) => [table, row.count]),
    ),
    Object.fromEntries(
      tables.map((table) => [table, table === "performance_sync_runs" ? 2 : 1]),
    ),
  );
  return {
    scope: "migration preservation only; not producer acceptance",
    namespace,
    workspaceId,
    actorId,
    ids,
    before,
  };
}
/** Raw PostgreSQL JSON text preserves all bigint digits and microseconds.
 * Only nine explicitly named added fields are projected away after23, and
 * their actual NULL/version0 values are asserted independently below. */
export async function captureLegacyPerformance(
  client,
  { namespace, workspaceId, after23 = false },
) {
  await owned(client, namespace, workspaceId);
  const result = {};
  for (const table of tables) {
    const added = additions[table] ?? [],
      columns = await columnNames(client, namespace, table);
    assert(
      added.every((column) => columns.includes(column) === after23),
      "expected pre/post23 column shape required",
    );
    const projection =
      "to_jsonb(t)" +
      (after23 && added.length
        ? " - ARRAY[" +
          added.map((column) => "'" + column + "'").join(",") +
          "]::text[]"
        : "");
    const [row] = await client.unsafe(
      `SELECT count(*)::int AS count,coalesce(jsonb_agg((${projection}) ORDER BY (${projection})::text),'[]'::jsonb)::text AS contents FROM ${relation(namespace, table)} t WHERE workspace_id=$1::uuid`,
      [workspaceId],
    );
    result[table] = {
      count: row.count,
      sha256: digest(row.contents),
      rawRowsJson: row.contents,
    };
    if (after23 && added.length) {
      const invalid = added
        .map((column) =>
          column === "metrics_configuration_version"
            ? `${column} IS DISTINCT FROM 0`
            : `${column} IS NOT NULL`,
        )
        .join(" OR ");
      const [bad] = await client.unsafe(
        `SELECT count(*)::int AS count FROM ${relation(namespace, table)} WHERE workspace_id=$1::uuid AND (${invalid})`,
        [workspaceId],
      );
      assert.equal(
        bad.count,
        0,
        "legacy fields must remain NULL/version0: " + table,
      );
    }
  }
  return result;
}
export async function assertLegacyPerformancePreserved(client, seed) {
  const after = await captureLegacyPerformance(client, {
    namespace: seed.namespace,
    workspaceId: seed.workspaceId,
    after23: true,
  });
  assert.deepEqual(
    after,
    seed.before,
    "all original row values must survive exactly; only explicit added fields excluded and checked",
  );
  return {
    scope: "migration preservation only",
    rowsPreserved: Object.values(after).reduce(
      (count, table) => count + table.count,
      0,
    ),
    tablesPreserved: tables.length,
    newFields: "NULL; source configuration version0",
    after,
  };
}
