import "server-only";

import { createHash } from "node:crypto";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  requireServiceWorkspaceInTransaction,
} from "@/lib/jobs/service";
import {
  type PerformanceActorContext,
  PerformanceError,
} from "../domain/contracts";
import { type PerformanceQuery, withPerformanceTx } from "./database";
import {
  type MetaVersionPolicy,
  type MetricsSourceBinding,
  type MetricsSourceConfiguration,
  type OwnerMetricsSetup,
  type OwnerMetricsSetupPort,
  type PerformanceSourceConfigurationPort,
  parseMetricsSourceBinding,
  SourceConfigurationError,
} from "./source-configuration";

type Selector = Readonly<{
  provider: "youtube" | "meta";
  upstreamAccountId: string;
}>;
export type MetricsConfigurationCommand = Readonly<{
  state: "active" | "disabled";
  expectedCurrentRevision: number;
}>;
export type MetricsConfigurationReceipt = Readonly<{
  sourceId: string;
  configurationRevision: number;
  state: "active" | "disabled";
}>;
const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const unavailable = () =>
  new PerformanceError(
    "PROVIDER_UNAVAILABLE",
    "Verified Analytics account configuration is unavailable. Reconnect the account or refresh its metadata.",
    503,
  );
const conflict = () =>
  new PerformanceError(
    "CONFLICT",
    "Source configuration changed. Reload before trying again.",
    409,
  );

function requiredTransaction(context: PerformanceActorContext): AppTx {
  if (!context.transaction) throw unavailable();
  return context.transaction;
}

function bindingFromRow(row: Record<string, unknown>): MetricsSourceBinding {
  const common = {
    workspaceId: String(row.workspace_id),
    sourceId: String(row.source_id),
    configurationRevision: Number(row.revision),
    provider: row.provider,
    upstreamKind: row.upstream_kind,
    upstreamAccountId: String(row.upstream_account_id),
    externalAccountId: String(row.external_account_id),
    upstreamBindingRevision: String(row.upstream_binding_revision),
    protocol: row.protocol,
    definitionVersion: String(row.definition_version),
    metadata: row.metadata,
  };
  return {
    ...common,
    ...(row.provider === "meta"
      ? {
          apiVersion: row.api_version,
          reportingTimeZone: row.reporting_time_zone,
        }
      : {}),
  } as MetricsSourceBinding;
}

async function retire(
  sql: PerformanceQuery,
  workspaceId: string,
  sourceId: string,
) {
  await sql`UPDATE performance_learnings SET status='stale',evidence_epoch=evidence_epoch+1,updated_at=now() WHERE workspace_id=${workspaceId} AND evidence_revision_ids && ARRAY(SELECT id FROM performance_metric_revisions WHERE workspace_id=${workspaceId} AND source_id=${sourceId})`;
  await sql`UPDATE performance_handoff_outbox o SET status='blocked',lease_until=NULL,sanitized_error='source_configuration_changed',updated_at=now() FROM performance_decisions d JOIN performance_learnings l ON l.workspace_id=d.workspace_id AND l.id=d.learning_id WHERE o.workspace_id=${workspaceId} AND o.workspace_id=d.workspace_id AND o.decision_id=d.id AND o.status IN ('queued','running') AND l.status='stale'`;
  await sql`UPDATE performance_decisions d SET state='blocked',version=version+1,updated_at=now() FROM performance_learnings l WHERE d.workspace_id=${workspaceId} AND l.workspace_id=d.workspace_id AND l.id=d.learning_id AND l.status='stale' AND d.state IN ('proposed','accepted')`;
  await sql`DELETE FROM performance_metric_heads WHERE workspace_id=${workspaceId} AND source_id=${sourceId}`;
  await sql`DELETE FROM performance_coverage_segments WHERE workspace_id=${workspaceId} AND source_id=${sourceId}`;
  await sql`DELETE FROM performance_sync_coverage_staging WHERE workspace_id=${workspaceId} AND source_id=${sourceId}`;
  await sql`UPDATE performance_sync_runs SET status='partial',sanitized_error='source_configuration_changed',lease_until=NULL,updated_at=now() WHERE workspace_id=${workspaceId} AND source_id=${sourceId} AND status IN ('queued','running')`;
}

export function createMetricsConfigurationStore(input: {
  publishing: OwnerMetricsSetupPort;
  advertising: OwnerMetricsSetupPort;
  metaVersionPolicy: MetaVersionPolicy;
}) {
  async function owner(context: PerformanceActorContext) {
    if (
      !context.transaction ||
      !context.workspaceContext ||
      context.workspaceContext.actor.userId !== context.actorId ||
      context.workspaceContext.workspaceId !== context.workspaceId
    )
      throw new PerformanceError(
        "FORBIDDEN",
        "Current workspace owner authority is required",
        403,
      );
    return requireWorkspaceInTransaction(
      context.transaction,
      context.workspaceContext.actor,
      context.workspaceId,
      "owner",
    );
  }
  async function setup(
    tx: AppTx,
    context: PerformanceActorContext,
    selector: Selector,
  ): Promise<OwnerMetricsSetup> {
    const actor = context.workspaceContext?.actor;
    if (!actor) throw unavailable();
    const value = await (selector.provider === "youtube"
      ? input.publishing
      : input.advertising
    ).inspectSetupForOwner({
      tx,
      actor,
      workspaceId: context.workspaceId,
      accountId: selector.upstreamAccountId,
    });
    if (
      !value ||
      value.provider !== selector.provider ||
      value.upstreamAccountId !== selector.upstreamAccountId
    )
      throw unavailable();
    return value;
  }
  async function replay(
    sql: PerformanceQuery,
    context: PerformanceActorContext,
    key: string,
    hash: string,
  ) {
    const [old] =
      await sql`SELECT command_hash,result FROM performance_metrics_configuration_receipts WHERE workspace_id=${context.workspaceId} AND actor_id=${context.actorId} AND request_key=${key}`;
    if (!old) return null;
    if (old.command_hash !== hash)
      throw new PerformanceError(
        "CONFLICT",
        "Idempotency key was used with a different configuration command",
        409,
      );
    return old.result as unknown as MetricsConfigurationReceipt;
  }
  async function receipt(
    sql: PerformanceQuery,
    context: PerformanceActorContext,
    key: string,
    hash: string,
    result: MetricsConfigurationReceipt,
  ) {
    await sql`INSERT INTO performance_metrics_configuration_receipts(workspace_id,actor_id,request_key,command_hash,source_id,result) VALUES(${context.workspaceId},${context.actorId},${key},${hash},${result.sourceId},${sql.json(result)})`;
    return result;
  }
  async function append(
    sql: PerformanceQuery,
    context: PerformanceActorContext,
    sourceId: string,
    revision: number,
    state: "active" | "disabled",
    verified: OwnerMetricsSetup,
  ) {
    const binding = parseMetricsSourceBinding(
      {
        ...verified,
        workspaceId: context.workspaceId,
        sourceId,
        configurationRevision: revision,
      },
      state === "disabled" ? { supports: () => true } : input.metaVersionPolicy,
    );
    await sql`INSERT INTO performance_metrics_configurations(workspace_id,source_id,revision,state,provider,upstream_kind,upstream_account_id,external_account_id,upstream_binding_revision,protocol,definition_version,metadata,api_version,reporting_time_zone,configured_by) VALUES(${context.workspaceId},${sourceId},${revision},${state},${binding.provider},${binding.upstreamKind},${binding.upstreamAccountId},${binding.externalAccountId},${binding.upstreamBindingRevision},${binding.protocol},${binding.definitionVersion},${sql.json(binding.metadata)},${binding.provider === "meta" ? binding.apiVersion : null},${binding.provider === "meta" ? binding.reportingTimeZone : null},${context.actorId})`;
    await retire(sql, context.workspaceId, sourceId);
    const metrics =
      binding.provider === "youtube"
        ? ["views", "likes", "comments"]
        : ["impressions", "spend"];
    await sql`UPDATE performance_sources SET metrics_configuration_version=${revision},current_metrics_configuration_revision=${revision},provider=${binding.provider},upstream_account_id=${binding.upstreamAccountId},metric_definition_version=${binding.definitionVersion},state=${state},fetch_generation=fetch_generation+1,capabilities=${sql.json({ metrics, filters: [] })},updated_at=now() WHERE workspace_id=${context.workspaceId} AND id=${sourceId}`;
    return { sourceId, configurationRevision: revision, state };
  }
  return {
    async validCurrentSourceIds(
      context: PerformanceActorContext,
      ids: readonly string[],
    ) {
      if (!context.transaction || !context.workspaceContext)
        throw unavailable();
      const tx = context.transaction,
        actor = context.workspaceContext.actor;
      await requireWorkspaceInTransaction(
        tx,
        actor,
        context.workspaceId,
        "member",
      );
      return withPerformanceTx(tx, async (sql) => {
        const rows =
          await sql`SELECT c.* FROM performance_sources s JOIN performance_metrics_configurations c ON c.workspace_id=s.workspace_id AND c.source_id=s.id AND c.revision=s.current_metrics_configuration_revision WHERE s.workspace_id=${context.workspaceId} AND s.id=ANY(${sql.array(ids)}::uuid[]) AND s.state='active' AND c.state='active' AND s.metrics_configuration_version=c.revision FOR SHARE OF s,c`;
        const valid: string[] = [];
        for (const row of rows) {
          let binding: MetricsSourceBinding;
          try {
            binding = parseMetricsSourceBinding(
              bindingFromRow(row),
              input.metaVersionPolicy,
            );
          } catch (error) {
            if (error instanceof SourceConfigurationError) continue;
            throw error;
          }
          const port =
            binding.provider === "youtube"
              ? input.publishing
              : input.advertising;
          if (
            await port.verifyBindingForMember({
              tx,
              actor,
              workspaceId: context.workspaceId,
              binding,
              configuredBy: String(row.configured_by),
            })
          )
            valid.push(binding.sourceId);
        }
        return valid;
      });
    },
    async list(context: PerformanceActorContext, cursor?: string | null) {
      if (!context.transaction || !context.workspaceContext)
        throw unavailable();
      await requireWorkspaceInTransaction(
        context.transaction,
        context.workspaceContext.actor,
        context.workspaceId,
        "member",
      );
      return withPerformanceTx(context.transaction, async (sql) => {
        const rows =
          await sql`SELECT id AS source_id,provider,upstream_account_id,state,metrics_configuration_version AS configuration_revision,current_metrics_configuration_revision IS NOT NULL AS configured FROM performance_sources WHERE workspace_id=${context.workspaceId} AND (${cursor ?? null}::uuid IS NULL OR id>${cursor ?? null}::uuid) ORDER BY id LIMIT 201`;
        const items = rows.slice(0, 200);
        return {
          items,
          nextCursor:
            rows.length > 200
              ? String(items[items.length - 1].source_id)
              : null,
        };
      });
    },
    async create(
      context: PerformanceActorContext,
      selector: Selector,
      key: string,
    ) {
      await owner(context);
      const hash = digest([
        "metrics.source.create.v1",
        selector.provider,
        selector.upstreamAccountId,
      ]);
      return withPerformanceTx(context.transaction, async (sql) => {
        const old = await replay(sql, context, key, hash);
        if (old) return old;
        if (!context.analyticsEntitled)
          throw new PerformanceError(
            "PLAN_REQUIRED",
            "Analytics access is unavailable",
            403,
          );
        const verified = await setup(
          requiredTransaction(context),
          context,
          selector,
        );
        const sourceKey = `metrics:${digest([verified.provider, verified.upstreamKind, verified.upstreamAccountId, verified.externalAccountId, verified.protocol])}`;
        const [existing] =
          await sql`SELECT id,metrics_configuration_version,state FROM performance_sources WHERE workspace_id=${context.workspaceId} AND source_key=${sourceKey} FOR UPDATE`;
        if (existing) {
          const [configuration] =
            await sql`SELECT upstream_binding_revision,state FROM performance_metrics_configurations WHERE workspace_id=${context.workspaceId} AND source_id=${existing.id} AND revision=${existing.metrics_configuration_version}`;
          if (
            configuration?.state !== "active" ||
            configuration.upstream_binding_revision !==
              verified.upstreamBindingRevision
          )
            throw new PerformanceError(
              "CONFLICT",
              "This source already exists. Verify its configuration to use the current account connection.",
              409,
            );
          return receipt(sql, context, key, hash, {
            sourceId: String(existing.id),
            configurationRevision: Number(
              existing.metrics_configuration_version,
            ),
            state: "active",
          });
        }
        const [source] =
          await sql`INSERT INTO performance_sources(workspace_id,source_key,provider,state) VALUES(${context.workspaceId},${sourceKey},${verified.provider},'unavailable') RETURNING id`;
        const result = await append(
          sql,
          context,
          String(source.id),
          1,
          "active",
          verified,
        );
        return receipt(sql, context, key, hash, result);
      });
    },
    async configure(
      context: PerformanceActorContext,
      sourceId: string,
      command: MetricsConfigurationCommand,
      key: string,
    ) {
      await owner(context);
      const hash = digest([
        "metrics.source.configure.v1",
        sourceId,
        command.state,
        command.expectedCurrentRevision,
      ]);
      return withPerformanceTx(context.transaction, async (sql) => {
        const old = await replay(sql, context, key, hash);
        if (old) return old;
        const [source] =
          await sql`SELECT id,metrics_configuration_version,current_metrics_configuration_revision FROM performance_sources WHERE workspace_id=${context.workspaceId} AND id=${sourceId} FOR UPDATE`;
        if (!source)
          throw new PerformanceError("NOT_FOUND", "Source not found", 404);
        const current = Number(source.metrics_configuration_version);
        if (
          current !== command.expectedCurrentRevision ||
          !Number.isSafeInteger(current + 1)
        )
          throw conflict();
        const [configuration] =
          await sql`SELECT * FROM performance_metrics_configurations WHERE workspace_id=${context.workspaceId} AND source_id=${sourceId} AND revision=${source.current_metrics_configuration_revision}`;
        if (!configuration) {
          if (command.state !== "disabled") throw unavailable();
          await retire(sql, context.workspaceId, sourceId);
          await sql`UPDATE performance_sources SET metrics_configuration_version=${current + 1},state='disabled',fetch_generation=fetch_generation+1,updated_at=now() WHERE workspace_id=${context.workspaceId} AND id=${sourceId}`;
          return receipt(sql, context, key, hash, {
            sourceId,
            configurationRevision: current + 1,
            state: "disabled",
          });
        }
        const prior = bindingFromRow(configuration);
        const {
          workspaceId: _wid,
          sourceId: _sid,
          configurationRevision: _revision,
          ...priorSetup
        } = prior;
        let verified: OwnerMetricsSetup = priorSetup;
        if (command.state === "active") {
          if (!context.analyticsEntitled)
            throw new PerformanceError(
              "PLAN_REQUIRED",
              "Analytics access is unavailable",
              403,
            );
          verified = await setup(requiredTransaction(context), context, {
            provider: prior.provider,
            upstreamAccountId: prior.upstreamAccountId,
          });
          if (
            verified.externalAccountId !== prior.externalAccountId ||
            verified.upstreamKind !== prior.upstreamKind ||
            verified.protocol !== prior.protocol
          )
            throw new PerformanceError(
              "CONFLICT",
              "Upstream identity changed. Create a new source.",
              409,
            );
        }
        return receipt(
          sql,
          context,
          key,
          hash,
          await append(
            sql,
            context,
            sourceId,
            current + 1,
            command.state,
            verified,
          ),
        );
      });
    },
    configuration: {
      async current(tx, context, sourceId) {
        assertServiceCapability(context.service, "performance.jobs.run");
        await requireServiceWorkspaceInTransaction(
          tx,
          context.service,
          context,
          "owner",
        );
        return withPerformanceTx(tx, async (sql) => {
          const [row] =
            await sql`SELECT c.* FROM performance_sources s JOIN performance_metrics_configurations c ON c.workspace_id=s.workspace_id AND c.source_id=s.id AND c.revision=s.current_metrics_configuration_revision WHERE s.workspace_id=${context.workspaceId} AND s.id=${sourceId} AND s.metrics_configuration_version=c.revision AND s.state=c.state FOR SHARE OF s,c`;
          return row
            ? ({
                ...bindingFromRow(row),
                state: row.state,
              } as MetricsSourceConfiguration)
            : null;
        });
      },
    } satisfies PerformanceSourceConfigurationPort,
  };
}
