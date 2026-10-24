import { createHash, createHmac } from "node:crypto";
import type { TransactionSql } from "postgres";
import {
  type PerformanceActorContext,
  PerformanceError,
} from "../domain/contracts";
import { assertImportTime, parseBigintString } from "../domain/validation";
import { performanceSql } from "./database";
import type { ProviderPage } from "./provider-adapter";

const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
function linkageHash(namespaceId: string, token: string): string {
  const key = process.env.PERFORMANCE_LINKAGE_HMAC_KEY;
  if (!key || key.length < 32)
    throw new PerformanceError(
      "UPSTREAM_FAILED",
      "Attribution key is not configured",
      503,
    );
  return createHmac("sha256", key)
    .update(`${namespaceId}\0${token}`)
    .digest("hex");
}
function optionalLinkageHash(
  namespaceId: string | null,
  token: string | null | undefined,
): string | null {
  if (!namespaceId || !token) return null;
  const key = process.env.PERFORMANCE_LINKAGE_HMAC_KEY;
  return key && key.length >= 32
    ? createHmac("sha256", key).update(`${namespaceId}\0${token}`).digest("hex")
    : null;
}
const requestSafeConversions = (
  items: ConversionImport[],
  namespaceId: string | null,
) =>
  items.map((item) => ({
    ...item,
    token: undefined,
    tokenHash: optionalLinkageHash(namespaceId, item.token),
  }));
async function enqueueAffectedAttributions(
  sql: TransactionSql,
  workspaceId: string,
  namespaceId: string,
  tokenHash: string,
  clickedAt: Date,
) {
  const rows =
    await sql`SELECT h.source_id,h.source_event_id FROM performance_conversion_heads h
    JOIN performance_conversion_revisions r ON r.workspace_id=h.workspace_id AND r.id=h.revision_id
    WHERE r.workspace_id=${workspaceId} AND r.token_namespace_id=${namespaceId} AND r.token_hash=${tokenHash}
      AND r.occurred_at >= ${clickedAt} AND r.occurred_at <= ${clickedAt}+interval '7 days'`;
  for (const row of rows)
    await sql`INSERT INTO performance_attribution_jobs(workspace_id,namespace_id,token_hash,source_id,source_event_id)
    VALUES(${workspaceId},${namespaceId},${tokenHash},${row.source_id},${row.source_event_id})
    ON CONFLICT(workspace_id,source_id,source_event_id) DO UPDATE SET state='queued',next_attempt_at=now()`;
}

export function assessCoverage(input: {
  from: Date;
  to: Date;
  sources: readonly string[];
  segments: readonly {
    source_id: string;
    metric: string;
    interval_start: Date;
    interval_end: Date;
    verified_at: Date;
    complete: boolean;
    baseline_available: boolean;
  }[];
  metric: string;
  cumulativeSources?: ReadonlySet<string>;
  now?: Date;
}) {
  if (!input.sources.length)
    return { state: "missing" as const, verifiedAt: null as string | null };
  const now = (input.now ?? new Date()).getTime();
  let oldest = Infinity;
  for (const sourceId of input.sources) {
    const segments = input.segments
      .filter(
        (segment) =>
          segment.source_id === sourceId && segment.metric === input.metric,
      )
      .sort((a, b) => a.interval_start.getTime() - b.interval_start.getTime());
    for (let index = 1; index < segments.length; index++) {
      if (
        segments[index].interval_start < segments[index - 1].interval_end &&
        segments[index].interval_end > input.from &&
        segments[index - 1].interval_start < input.to
      ) {
        return {
          state: "partial" as const,
          verifiedAt: Number.isFinite(oldest)
            ? new Date(oldest).toISOString()
            : null,
        };
      }
    }
    let cursor = input.from.getTime();
    let priorEnd = -Infinity;
    for (const segment of segments) {
      const start = segment.interval_start.getTime(),
        end = segment.interval_end.getTime();
      if (
        end > input.from.getTime() &&
        start < input.to.getTime() &&
        start < priorEnd
      )
        return {
          state: "partial" as const,
          verifiedAt: Number.isFinite(oldest)
            ? new Date(oldest).toISOString()
            : null,
        };
      if (end <= cursor || start >= input.to.getTime()) continue;
      if (
        start > cursor ||
        !segment.complete ||
        (input.cumulativeSources?.has(sourceId) && !segment.baseline_available)
      ) {
        return {
          state: "partial" as const,
          verifiedAt: Number.isFinite(oldest)
            ? new Date(oldest).toISOString()
            : null,
        };
      }
      if (start < cursor)
        return {
          state: "partial" as const,
          verifiedAt: Number.isFinite(oldest)
            ? new Date(oldest).toISOString()
            : null,
        };
      oldest = Math.min(oldest, segment.verified_at.getTime());
      if (oldest < now - 86400000)
        return {
          state: "stale" as const,
          verifiedAt: new Date(oldest).toISOString(),
        };
      cursor = Math.min(input.to.getTime(), end);
      priorEnd = end;
      if (cursor === input.to.getTime()) break;
    }
    if (cursor < input.to.getTime())
      return {
        state: "partial" as const,
        verifiedAt: Number.isFinite(oldest)
          ? new Date(oldest).toISOString()
          : null,
      };
  }
  return {
    state: "complete" as const,
    verifiedAt: Number.isFinite(oldest) ? new Date(oldest).toISOString() : null,
  };
}

export type ConversionImport = {
  sourceEventId: string;
  revision: number;
  type: "signup" | "purchase";
  occurredAt: Date;
  token?: string | null;
  amountMinor?: string | null;
  currency?: string | null;
};

export async function readAnalytics(
  context: PerformanceActorContext,
  query: {
    from: Date;
    to: Date;
    platform?: string;
    accountId?: string;
    formatId?: string;
    avatarId?: string;
    campaignId?: string;
  },
) {
  if (query.formatId || query.avatarId || query.campaignId)
    throw new PerformanceError(
      "VALIDATION",
      "Creative and campaign filters are unavailable until the metadata mapping contract is connected",
      400,
    );
  const sourceConditions = ["workspace_id=$1", "state='active'"];
  const sourceParams: (string | Date)[] = [context.workspaceId];
  if (query.platform) {
    sourceParams.push(query.platform);
    sourceConditions.push(`provider=$${sourceParams.length}`);
  }
  if (query.accountId) {
    sourceParams.push(query.accountId);
    sourceConditions.push(`upstream_account_id=$${sourceParams.length}`);
  }
  const sources = await performanceSql.unsafe(
    `SELECT id,provider,state,capabilities FROM performance_sources WHERE ${sourceConditions.join(" AND ")}`,
    sourceParams,
  );
  const sourceIds = sources.map((source) => source.id as string);
  const requiredMetrics = [
    "views",
    "likes",
    "comments",
    "impressions",
    "spend",
  ];
  if (sourceIds.length === 0) {
    const coverage = requiredMetrics.map((metric) => ({
      metric,
      state: "missing",
      verifiedAt: null,
    }));
    return {
      range: { from: query.from.toISOString(), to: query.to.toISOString() },
      totals: requiredMetrics.map((metric) => ({
        metric,
        value: null,
        knownSubtotal: null,
        reason: "no_source",
      })),
      series: [],
      coverage,
      freshness: "missing",
      completeness: "partial",
      unmappedRecords: 0,
      currencies: [],
      sources,
    };
  }
  const sourceFilters =
    "r.source_id = ANY($2::uuid[]) AND r.interval_start >= $3 AND r.interval_end <= $4";
  const revisions = await performanceSql.unsafe(
    `SELECT r.id, r.source_id, r.logical_key, r.metric, r.definition_version, r.interval_start, r.interval_end,
            r.observation_kind, r.value, r.amount_minor, r.currency, r.dimensions, r.provider_as_of,
            h.revision_order
       FROM performance_metric_heads h
       JOIN performance_metric_revisions r ON r.workspace_id=h.workspace_id AND r.id=h.revision_id
      WHERE r.workspace_id=$1 AND ${sourceFilters}`,
    [context.workspaceId, sourceIds, query.from, query.to],
  );
  const selected = revisions.filter((row) => {
    const dimensions = row.dimensions as Record<string, unknown>;
    return (
      (!query.formatId || dimensions.formatId === query.formatId) &&
      (!query.avatarId || dimensions.avatarId === query.avatarId) &&
      (!query.campaignId || dimensions.campaignId === query.campaignId)
    );
  });
  const overlap = selected.some((row, index) =>
    selected.some(
      (other, otherIndex) =>
        index < otherIndex &&
        row.metric === other.metric &&
        row.source_id === other.source_id &&
        row.definition_version === other.definition_version &&
        JSON.stringify(row.dimensions) === JSON.stringify(other.dimensions) &&
        new Date(row.interval_start).getTime() <
          new Date(other.interval_end).getTime() &&
        new Date(other.interval_start).getTime() <
          new Date(row.interval_end).getTime(),
    ),
  );
  const segmentRows = await performanceSql.unsafe(
    `SELECT source_id,metric,definition_version,dimensions_hash,interval_start,interval_end,verified_at,complete,baseline_available
    FROM performance_coverage_segments WHERE workspace_id=$1 AND source_id=ANY($2::uuid[])
      AND interval_start < $4 AND interval_end > $3`,
    [context.workspaceId, sourceIds, query.from, query.to],
  );
  const coverage = requiredMetrics.map((metric) => {
    const supported = sources.filter(
      (source) =>
        Array.isArray(
          (source.capabilities as { metrics?: unknown })?.metrics,
        ) &&
        (source.capabilities as { metrics: string[] }).metrics.includes(metric),
    );
    if (!supported.length)
      return { metric, state: "unsupported", verifiedAt: null, sources: [] };
    const perSource = supported.map((source) => {
      const sourceMetric = selected.filter(
        (row) => row.source_id === source.id && row.metric === metric,
      );
      const definitions = [
        ...new Set(sourceMetric.map((row) => row.definition_version)),
      ];
      if (definitions.length !== 1)
        return { sourceId: source.id, state: "partial", verifiedAt: null };
      const partitioned = sourceMetric.some(
        (row) => JSON.stringify(row.dimensions) !== "{}",
      );
      if (partitioned)
        return { sourceId: source.id, state: "partial", verifiedAt: null };
      const sourceSegments = segmentRows.filter(
        (row) =>
          row.source_id === source.id &&
          row.metric === metric &&
          row.definition_version === definitions[0] &&
          row.dimensions_hash === hash({}),
      );
      const cumulativeSources = new Set(
        sourceMetric.some((row) => row.observation_kind === "cumulative")
          ? [source.id]
          : [],
      );
      const assessed = assessCoverage({
        from: query.from,
        to: query.to,
        sources: [source.id],
        segments: sourceSegments as never,
        metric,
        cumulativeSources,
      });
      return { sourceId: source.id, ...assessed };
    });
    const state = perSource.some((row) => row.state === "stale")
      ? "stale"
      : perSource.every((row) => row.state === "complete")
        ? "complete"
        : perSource.some((row) => row.state === "missing")
          ? "missing"
          : "partial";
    const verifiedAt =
      perSource
        .map((row) => row.verifiedAt)
        .filter(Boolean)
        .sort()[0] ?? null;
    return { metric, state, verifiedAt, sources: perSource };
  });
  const complete =
    coverage.every((item) => item.state === "complete") && !overlap;
  const metricRows = requiredMetrics.map((metric) => {
    const values = selected.filter((row) => row.metric === metric);
    if (
      coverage.find((item) => item.metric === metric)?.state === "unsupported"
    )
      return {
        metric,
        value: null,
        knownSubtotal: null,
        reason: "unsupported",
      };
    if (metric === "spend")
      return {
        metric,
        value: null,
        knownSubtotal: null,
        reason: "currency_bucketed",
      };
    if (values.some((row) => row.observation_kind === "cumulative"))
      return {
        metric,
        value: null,
        knownSubtotal: null,
        reason: "cumulative_boundary_unavailable",
      };
    if (overlap)
      return { metric, value: null, reason: "overlapping_intervals" };
    if (values.length === 0 || values.some((row) => row.value === null))
      return {
        metric,
        value: null,
        knownSubtotal: null,
        reason: "unknown_component",
      };
    const value = values.reduce(
      (sum, row) => sum + BigInt(row.value),
      BigInt("0"),
    );
    const metricComplete =
      coverage.find((item) => item.metric === metric)?.state === "complete";
    return {
      metric,
      value: metricComplete ? value.toString() : null,
      knownSubtotal: metricComplete ? null : value.toString(),
      reason: metricComplete ? null : "partial_coverage",
    };
  });
  const currencyTotals = [
    ...new Set(
      selected
        .filter((row) => row.amount_minor !== null)
        .map((row) => row.currency as string),
    ),
  ].map((currency) => {
    const amounts = selected.filter(
      (row) => row.currency === currency && row.amount_minor !== null,
    );
    const amount = amounts.reduce(
      (sum, row) => sum + BigInt(row.amount_minor),
      BigInt("0"),
    );
    return {
      metric: "spend",
      currency,
      amountMinor: amount.toString(),
      definitionVersions: [
        ...new Set(amounts.map((row) => row.definition_version)),
      ],
    };
  });
  const series = selected.map((row) => ({
    metric: row.metric,
    from: new Date(row.interval_start).toISOString(),
    to: new Date(row.interval_end).toISOString(),
    value:
      row.observation_kind === "interval" && row.value !== null
        ? String(row.value)
        : null,
    currency: row.currency,
    amountMinor: row.amount_minor === null ? null : String(row.amount_minor),
    definition: row.definition_version,
    provenance: "provider_revision",
    revision: String(row.revision_order),
  }));
  const unmapped = selected.reduce(
    (count, row) =>
      count +
      (Object.values(row.dimensions as Record<string, unknown>).some(
        (v) => v === null,
      )
        ? 1
        : 0),
    0,
  );
  return {
    range: { from: query.from.toISOString(), to: query.to.toISOString() },
    totals: metricRows,
    currencyTotals,
    series,
    coverage,
    freshness: complete
      ? "fresh"
      : coverage.some((item) => item.state === "stale")
        ? "stale"
        : "partial",
    completeness: complete ? "complete" : "partial",
    unmappedRecords: unmapped,
    currencies: [
      ...new Set(
        selected.filter((row) => row.currency).map((row) => row.currency),
      ),
    ],
    sources,
  };
}

export async function insertConversionBatch(input: {
  context: PerformanceActorContext;
  sourceId: string;
  namespaceId: string | null;
  consentGeneration: number;
  attributionAllowed: boolean;
  items: ConversionImport[];
  idempotencyKey: string;
}) {
  const requestHash = hash(
    requestSafeConversions(input.items, input.namespaceId),
  );
  return performanceSql.begin(async (sql) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.context.workspaceId}:conversions.import:${input.context.actorId}:${input.idempotencyKey}`},0))`;
    const existingKey =
      await sql`SELECT payload_hash,result,status FROM performance_request_keys
      WHERE workspace_id=${input.context.workspaceId} AND actor_id=${input.context.actorId}
        AND operation='conversions.import' AND idempotency_key=${input.idempotencyKey} FOR UPDATE`;
    if (existingKey.length) {
      if (existingKey[0].payload_hash !== requestHash)
        throw new PerformanceError(
          "CONFLICT",
          "Idempotency key was used with a different payload",
          409,
        );
      if (existingKey[0].status === "committed") return existingKey[0].result;
      throw new PerformanceError(
        "CONFLICT",
        "An operation with this idempotency key is already in progress",
        409,
      );
    }
    await sql`INSERT INTO performance_request_keys(workspace_id,actor_id,operation,idempotency_key,payload_hash,status,expires_at)
      VALUES(${input.context.workspaceId},${input.context.actorId},'conversions.import',${input.idempotencyKey},${requestHash},'pending',now()+interval '24 hours')`;
    const [consent] =
      await sql`SELECT enabled,generation FROM performance_attribution_consent WHERE workspace_id=${input.context.workspaceId} FOR UPDATE`;
    const canLink =
      Boolean(consent?.enabled) &&
      Number(consent?.generation) === input.consentGeneration &&
      input.attributionAllowed &&
      Boolean(input.namespaceId) &&
      Boolean(process.env.PERFORMANCE_LINKAGE_HMAC_KEY);
    const source =
      await sql`SELECT id FROM performance_sources WHERE workspace_id=${input.context.workspaceId} AND id=${input.sourceId} AND state='active' FOR SHARE`;
    if (!source.length)
      throw new PerformanceError("NOT_FOUND", "Source not found", 404);
    const outcomes: { sourceEventId: string; status: string }[] = [];
    for (const item of input.items) {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.context.workspaceId}:conversion:${input.sourceId}:${item.sourceEventId}`},0))`;
      assertImportTime(item.occurredAt);
      const amount =
        item.amountMinor == null ? null : parseBigintString(item.amountMinor);
      const retainedToken =
        canLink &&
        item.token &&
        item.occurredAt.getTime() >= Date.now() - 30 * 86400000
          ? item.token
          : null;
      const comparisonTokenHash = optionalLinkageHash(
        input.namespaceId,
        item.token,
      );
      const tokenHash =
        retainedToken && input.namespaceId
          ? linkageHash(input.namespaceId, retainedToken)
          : null;
      const payloadHash = hash({
        ...item,
        token: undefined,
        tokenHash: comparisonTokenHash,
      });
      const rows =
        await sql`SELECT id,payload_hash FROM performance_conversion_revisions
        WHERE workspace_id=${input.context.workspaceId} AND source_id=${input.sourceId}
          AND source_event_id=${item.sourceEventId} AND revision=${item.revision} FOR UPDATE`;
      if (rows.length) {
        if (rows[0].payload_hash !== payloadHash)
          throw new PerformanceError(
            "CONFLICT",
            "Conversion revision has conflicting content",
            409,
          );
        outcomes.push({
          sourceEventId: item.sourceEventId,
          status: "replayed",
        });
        continue;
      }
      const [revision] = await sql`INSERT INTO performance_conversion_revisions
        (workspace_id,source_id,source_event_id,revision,payload_hash,conversion_type,occurred_at,token_hash,token_namespace_id,amount_minor,currency)
        VALUES(${input.context.workspaceId},${input.sourceId},${item.sourceEventId},${item.revision},${payloadHash},${item.type},${item.occurredAt},${tokenHash},${tokenHash ? input.namespaceId : null},${amount},${item.currency ?? null})
        RETURNING id`;
      const [head] =
        await sql`SELECT revision FROM performance_conversion_heads WHERE workspace_id=${input.context.workspaceId}
        AND source_id=${input.sourceId} AND source_event_id=${item.sourceEventId} FOR UPDATE`;
      if (!head) {
        await sql`INSERT INTO performance_conversion_heads(workspace_id,source_id,source_event_id,revision_id,revision)
          VALUES(${input.context.workspaceId},${input.sourceId},${item.sourceEventId},${revision.id},${item.revision})`;
      } else if (Number(head.revision) < item.revision) {
        await sql`UPDATE performance_conversion_heads SET revision_id=${revision.id},revision=${item.revision},updated_at=now()
          WHERE workspace_id=${input.context.workspaceId} AND source_id=${input.sourceId} AND source_event_id=${item.sourceEventId}`;
      }
      if (tokenHash && item.revision >= Number(head?.revision ?? -1)) {
        await sql`INSERT INTO performance_token_history_epochs(workspace_id,namespace_id,token_hash,consent_generation)
          VALUES(${input.context.workspaceId},${input.namespaceId},${tokenHash},${input.consentGeneration})
          ON CONFLICT(workspace_id,namespace_id,token_hash) DO UPDATE SET epoch=performance_token_history_epochs.epoch+1,updated_at=now()`;
        await sql`INSERT INTO performance_attribution_jobs(workspace_id,namespace_id,token_hash,source_id,source_event_id)
          VALUES(${input.context.workspaceId},${input.namespaceId},${tokenHash},${input.sourceId},${item.sourceEventId})
          ON CONFLICT(workspace_id,source_id,source_event_id) DO UPDATE SET state='queued',next_attempt_at=now()`;
      }
      outcomes.push({
        sourceEventId: item.sourceEventId,
        status:
          item.revision > Number(head?.revision ?? -1)
            ? "current"
            : "historical",
      });
    }
    const result = { accepted: outcomes.length, outcomes };
    await sql`UPDATE performance_request_keys SET status='committed',result=${sql.json(result)},updated_at=now()
      WHERE workspace_id=${input.context.workspaceId} AND actor_id=${input.context.actorId}
        AND operation='conversions.import' AND idempotency_key=${input.idempotencyKey}`;
    return result;
  });
}

export async function insertTouchpointBatch(input: {
  context: PerformanceActorContext;
  sourceId: string;
  namespaceId: string;
  consentGeneration: number;
  items: {
    sourceEventId: string;
    revision: number;
    token: string;
    placementId: string;
    clickedAt: Date;
  }[];
  coverage: {
    token: string;
    start: Date;
    end: Date;
    closedThrough: Date;
    complete: boolean;
  }[];
  idempotencyKey: string;
}) {
  for (const segment of input.coverage) {
    if (
      segment.end <= segment.start ||
      segment.closedThrough > new Date(Date.now() + 5 * 60000)
    )
      throw new PerformanceError(
        "VALIDATION",
        "Invalid history coverage boundary",
        400,
      );
  }
  const payloadHash = hash({
    items: input.items.map((item) => ({
      ...item,
      token: undefined,
      tokenHash: linkageHash(input.namespaceId, item.token),
    })),
    coverage: input.coverage.map((segment) => ({
      ...segment,
      token: undefined,
      tokenHash: linkageHash(input.namespaceId, segment.token),
    })),
  });
  return performanceSql.begin(async (sql) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.context.workspaceId}:touchpoints.import:${input.context.actorId}:${input.idempotencyKey}`},0))`;
    const [consent] =
      await sql`SELECT enabled,generation FROM performance_attribution_consent WHERE workspace_id=${input.context.workspaceId} FOR UPDATE`;
    if (
      !consent?.enabled ||
      Number(consent.generation) !== input.consentGeneration
    )
      throw new PerformanceError(
        "FORBIDDEN",
        "Attribution consent changed",
        403,
      );
    const [source] =
      await sql`SELECT id FROM performance_sources WHERE workspace_id=${input.context.workspaceId} AND id=${input.sourceId} AND token_namespace_id=${input.namespaceId} AND state='active' FOR SHARE`;
    if (!source)
      throw new PerformanceError("NOT_FOUND", "Source not found", 404);
    const [requestKey] =
      await sql`SELECT payload_hash,result,status FROM performance_request_keys WHERE workspace_id=${input.context.workspaceId}
      AND actor_id=${input.context.actorId} AND operation='touchpoints.import' AND idempotency_key=${input.idempotencyKey} FOR UPDATE`;
    if (requestKey) {
      if (requestKey.payload_hash !== payloadHash)
        throw new PerformanceError(
          "CONFLICT",
          "Idempotency key was used with a different payload",
          409,
        );
      if (requestKey.status === "committed") return requestKey.result;
      throw new PerformanceError(
        "CONFLICT",
        "An operation with this idempotency key is already in progress",
        409,
      );
    }
    await sql`INSERT INTO performance_request_keys(workspace_id,actor_id,operation,idempotency_key,payload_hash,status,expires_at)
      VALUES(${input.context.workspaceId},${input.context.actorId},'touchpoints.import',${input.idempotencyKey},${payloadHash},'pending',now()+interval '24 hours')`;
    const now = Date.now();
    let accepted = 0;
    for (const item of input.items) {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.context.workspaceId}:touchpoint:${input.sourceId}:${item.sourceEventId}`},0))`;
      assertImportTime(item.clickedAt);
      const tokenHash = linkageHash(input.namespaceId, item.token);
      const itemHash = hash({ ...item, tokenHash });
      const [existing] =
        await sql`SELECT id,revision,payload_hash,namespace_id,token_hash,clicked_at FROM performance_touchpoints WHERE workspace_id=${input.context.workspaceId}
        AND source_id=${input.sourceId} AND source_event_id=${item.sourceEventId} FOR UPDATE`;
      if (existing) {
        if (Number(existing.revision) === item.revision) {
          if (existing.payload_hash !== itemHash)
            throw new PerformanceError(
              "CONFLICT",
              "Touchpoint revision has conflicting content",
              409,
            );
          continue;
        }
        if (Number(existing.revision) > item.revision) continue;
      }
      if (item.clickedAt.getTime() < now - 8 * 86400000) {
        await sql`INSERT INTO performance_token_history_epochs(workspace_id,namespace_id,token_hash,consent_generation)
          VALUES(${input.context.workspaceId},${input.namespaceId},${tokenHash},${input.consentGeneration})
          ON CONFLICT(workspace_id,namespace_id,token_hash) DO UPDATE SET epoch=performance_token_history_epochs.epoch+1,updated_at=now()`;
        await sql`UPDATE performance_history_coverage SET complete=false,purged_gap=true,verified_at=now()
          WHERE workspace_id=${input.context.workspaceId} AND namespace_id=${input.namespaceId} AND token_hash=${tokenHash}
            AND interval_start <= ${item.clickedAt} AND interval_end >= ${item.clickedAt}`;
        await enqueueAffectedAttributions(
          sql,
          input.context.workspaceId,
          input.namespaceId,
          tokenHash,
          item.clickedAt,
        );
        continue;
      }
      if (
        existing &&
        (existing.token_hash !== tokenHash ||
          new Date(existing.clicked_at).getTime() !== item.clickedAt.getTime())
      ) {
        await sql`INSERT INTO performance_token_history_epochs(workspace_id,namespace_id,token_hash,consent_generation)
          VALUES(${input.context.workspaceId},${existing.namespace_id},${existing.token_hash},${input.consentGeneration})
          ON CONFLICT(workspace_id,namespace_id,token_hash) DO UPDATE SET epoch=performance_token_history_epochs.epoch+1,updated_at=now()`;
        await sql`UPDATE performance_history_coverage SET complete=false,verified_at=now()
          WHERE workspace_id=${input.context.workspaceId} AND namespace_id=${existing.namespace_id} AND token_hash=${existing.token_hash}
            AND interval_start <= ${new Date(existing.clicked_at)} AND interval_end >= ${new Date(existing.clicked_at)}`;
        await enqueueAffectedAttributions(
          sql,
          input.context.workspaceId,
          existing.namespace_id,
          existing.token_hash,
          new Date(existing.clicked_at),
        );
      }
      if (existing) {
        await sql`UPDATE performance_touchpoints SET revision=${item.revision},payload_hash=${itemHash},token_hash=${tokenHash},placement_id=${item.placementId},clicked_at=${item.clickedAt},consent_generation=${input.consentGeneration},expires_at=${item.clickedAt}+interval '8 days'
          WHERE workspace_id=${input.context.workspaceId} AND id=${existing.id}`;
      } else {
        await sql`INSERT INTO performance_touchpoints(workspace_id,source_id,source_event_id,revision,payload_hash,namespace_id,token_hash,placement_id,clicked_at,consent_generation,expires_at)
          VALUES(${input.context.workspaceId},${input.sourceId},${item.sourceEventId},${item.revision},${itemHash},${input.namespaceId},${tokenHash},${item.placementId},${item.clickedAt},${input.consentGeneration},${item.clickedAt}+interval '8 days')`;
      }
      await sql`INSERT INTO performance_token_history_epochs(workspace_id,namespace_id,token_hash,consent_generation)
        VALUES(${input.context.workspaceId},${input.namespaceId},${tokenHash},${input.consentGeneration})
        ON CONFLICT(workspace_id,namespace_id,token_hash) DO UPDATE SET epoch=performance_token_history_epochs.epoch+1,updated_at=now()`;
      await sql`UPDATE performance_history_coverage SET complete=false,verified_at=now()
        WHERE workspace_id=${input.context.workspaceId} AND namespace_id=${input.namespaceId} AND token_hash=${tokenHash}
          AND interval_start <= ${item.clickedAt} AND interval_end >= ${item.clickedAt}`;
      await enqueueAffectedAttributions(
        sql,
        input.context.workspaceId,
        input.namespaceId,
        tokenHash,
        item.clickedAt,
      );
      accepted++;
    }
    for (const segment of input.coverage) {
      const tokenHash = linkageHash(input.namespaceId, segment.token);
      await sql`INSERT INTO performance_token_history_epochs(workspace_id,namespace_id,token_hash,consent_generation)
        VALUES(${input.context.workspaceId},${input.namespaceId},${tokenHash},${input.consentGeneration}) ON CONFLICT DO NOTHING`;
      const [epoch] =
        await sql`SELECT epoch FROM performance_token_history_epochs WHERE workspace_id=${input.context.workspaceId} AND namespace_id=${input.namespaceId} AND token_hash=${tokenHash} FOR UPDATE`;
      await sql`INSERT INTO performance_history_coverage(workspace_id,namespace_id,token_hash,interval_start,interval_end,closed_through,complete,purged_gap,verified_at,epoch)
        VALUES(${input.context.workspaceId},${input.namespaceId},${tokenHash},${segment.start},${segment.end},${segment.closedThrough},${segment.complete},false,now(),${epoch.epoch})
        ON CONFLICT(workspace_id,namespace_id,token_hash,interval_start,interval_end) DO UPDATE SET
          closed_through=EXCLUDED.closed_through,complete=EXCLUDED.complete AND NOT performance_history_coverage.purged_gap,
          purged_gap=performance_history_coverage.purged_gap OR EXCLUDED.purged_gap,verified_at=EXCLUDED.verified_at,epoch=EXCLUDED.epoch`;
      await enqueueAffectedAttributions(
        sql,
        input.context.workspaceId,
        input.namespaceId,
        tokenHash,
        segment.start,
      );
    }
    const result = { accepted, coverageSegments: input.coverage.length };
    await sql`UPDATE performance_request_keys SET status='committed',result=${sql.json(result)},updated_at=now()
      WHERE workspace_id=${input.context.workspaceId} AND actor_id=${input.context.actorId}
        AND operation='touchpoints.import' AND idempotency_key=${input.idempotencyKey}`;
    return result;
  });
}

export async function readConversions(
  context: PerformanceActorContext,
  from: Date,
  to: Date,
) {
  return performanceSql.unsafe(
    `SELECT r.source_event_id,r.conversion_type,r.occurred_at,r.amount_minor,r.currency,a.state AS attribution_state
    FROM performance_conversion_heads h
    JOIN performance_conversion_revisions r ON r.workspace_id=h.workspace_id AND r.id=h.revision_id
    LEFT JOIN performance_attribution_heads ah ON ah.workspace_id=h.workspace_id AND ah.source_id=h.source_id AND ah.source_event_id=h.source_event_id
    LEFT JOIN performance_attribution_results a ON a.workspace_id=ah.workspace_id AND a.id=ah.result_id
    WHERE h.workspace_id=$1 AND r.occurred_at >= $2 AND r.occurred_at < $3 ORDER BY r.occurred_at DESC LIMIT 100`,
    [context.workspaceId, from, to],
  );
}

export async function syncStatus(context: PerformanceActorContext, id: string) {
  const rows =
    await performanceSql`SELECT id,status,range_start,range_end,attempt,next_attempt_at,sanitized_error
    FROM performance_sync_runs WHERE workspace_id=${context.workspaceId} AND id=${id}`;
  if (!rows.length)
    throw new PerformanceError("NOT_FOUND", "Sync run not found", 404);
  return rows[0];
}

export async function queueSync(
  context: PerformanceActorContext,
  sourceId: string,
  from: Date,
  to: Date,
  key: string,
) {
  const payloadHash = hash({
    sourceId,
    from: from.toISOString(),
    to: to.toISOString(),
  });
  return performanceSql.begin(async (sql) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${context.workspaceId}:sync:${context.actorId}:${key}`},0))`;
    const [oldKey] =
      await sql`SELECT payload_hash,result,status FROM performance_request_keys WHERE workspace_id=${context.workspaceId}
      AND actor_id=${context.actorId} AND operation='sync.create' AND idempotency_key=${key} FOR UPDATE`;
    if (oldKey) {
      if (oldKey.payload_hash !== payloadHash)
        throw new PerformanceError(
          "CONFLICT",
          "Idempotency key was used with a different sync request",
          409,
        );
      if (oldKey.status === "committed") return oldKey.result;
      throw new PerformanceError(
        "CONFLICT",
        "Sync request is already in progress",
        409,
      );
    }
    const [source] =
      await sql`SELECT id,fetch_generation FROM performance_sources WHERE workspace_id=${context.workspaceId} AND id=${sourceId} AND state='active' FOR UPDATE`;
    if (!source)
      throw new PerformanceError(
        "PROVIDER_UNAVAILABLE",
        "No configured provider source is available",
        503,
      );
    const [active] =
      await sql`SELECT id,status FROM performance_sync_runs WHERE workspace_id=${context.workspaceId} AND source_id=${sourceId}
      AND range_start=${from} AND range_end=${to} AND status IN ('queued','running') FOR UPDATE`;
    let run: typeof active;
    if (active) run = active;
    else {
      const generation = Number(source.fetch_generation) + 1;
      await sql`UPDATE performance_sources SET fetch_generation=${generation},updated_at=now() WHERE workspace_id=${context.workspaceId} AND id=${sourceId}`;
      await sql`UPDATE performance_sync_runs SET status='partial',sanitized_error='superseded',lease_until=NULL,updated_at=now()
        WHERE workspace_id=${context.workspaceId} AND source_id=${sourceId} AND status='running'`;
      [run] =
        await sql`INSERT INTO performance_sync_runs(workspace_id,source_id,request_key,range_start,range_end,fetch_generation)
        VALUES(${context.workspaceId},${sourceId},${key},${from},${to},${generation}) RETURNING id,status`;
    }
    const result = { id: run.id, status: run.status };
    await sql`INSERT INTO performance_request_keys(workspace_id,actor_id,operation,idempotency_key,payload_hash,result,status,expires_at)
      VALUES(${context.workspaceId},${context.actorId},'sync.create',${key},${payloadHash},${sql.json(result)},'committed',now()+interval '24 hours')`;
    return result;
  });
}

/** Bounded lease acquisition for a worker invocation; every commit checks this fence. */
export async function claimSyncBatch(limit = 10, leaseSeconds = 60) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50)
    throw new Error("limit must be 1..50");
  if (
    !Number.isInteger(leaseSeconds) ||
    leaseSeconds < 10 ||
    leaseSeconds > 300
  )
    throw new Error("leaseSeconds must be 10..300");
  return performanceSql.begin(
    async (sql) => sql`
    WITH candidates AS (
      SELECT workspace_id,id FROM performance_sync_runs
       WHERE status='queued' OR (status='running' AND lease_until < now())
       ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT ${limit}
    )
    UPDATE performance_sync_runs r SET status='running',attempt=r.attempt+1,lease_fence=r.lease_fence+1,
      lease_until=now()+(${leaseSeconds} * interval '1 second'),updated_at=now()
    FROM candidates c WHERE r.id=c.id AND r.workspace_id=c.workspace_id
    RETURNING r.id,r.workspace_id,r.source_id,r.range_start,r.range_end,r.lease_fence,r.fetch_generation,r.cursor,r.attempt
  `,
  );
}

export async function finishSync(input: {
  workspaceId: string;
  runId: string;
  fence: number;
  status: "succeeded" | "partial" | "failed";
  sanitizedError?: string;
}) {
  const rows =
    await performanceSql`UPDATE performance_sync_runs SET status=${input.status},sanitized_error=${input.sanitizedError ?? null},lease_until=NULL,updated_at=now()
    WHERE workspace_id=${input.workspaceId} AND id=${input.runId} AND status='running' AND lease_fence=${input.fence}
    RETURNING id`;
  if (!rows.length)
    throw new PerformanceError(
      "CONFLICT",
      "Sync lease is expired or superseded",
      409,
    );
}

export async function persistProviderPage(input: {
  workspaceId: string;
  runId: string;
  sourceId: string;
  fence: number;
  page: ProviderPage;
}) {
  return performanceSql.begin(async (sql) => {
    const run =
      await sql`SELECT range_start,range_end,cursor,lease_fence,fetch_generation FROM performance_sync_runs
      WHERE workspace_id=${input.workspaceId} AND id=${input.runId} AND source_id=${input.sourceId} AND status='running' FOR UPDATE`;
    if (!run.length || Number(run[0].lease_fence) !== input.fence)
      throw new PerformanceError(
        "CONFLICT",
        "Sync lease is expired or superseded",
        409,
      );
    const [source] =
      await sql`SELECT id,fetch_generation,capabilities FROM performance_sources WHERE workspace_id=${input.workspaceId} AND id=${input.sourceId} FOR UPDATE`;
    if (!source)
      throw new PerformanceError("NOT_FOUND", "Source not found", 404);
    if (Number(source.fetch_generation) !== Number(run[0].fetch_generation))
      throw new PerformanceError(
        "CONFLICT",
        "A newer provider fetch superseded this result",
        409,
      );
    let correction = false;
    for (const observation of input.page.observations) {
      if (
        !Number.isSafeInteger(observation.revisionOrder) ||
        observation.revisionOrder !== Number(run[0].fetch_generation)
      )
        throw new PerformanceError(
          "VALIDATION",
          "Provider revision is not fenced to the active fetch generation",
          400,
        );
      const {
        revisionKey: _revisionKey,
        revisionOrder: _revisionOrder,
        payloadHash: suppliedHash,
        providerAsOf: _providerAsOf,
        ...normalized
      } = observation;
      if (hash(normalized) !== suppliedHash)
        throw new PerformanceError(
          "CONFLICT",
          "Provider payload hash does not match observation content",
          409,
        );
      if (observation.value !== null)
        parseBigintString(observation.value, { nonNegative: true });
      if (observation.amountMinor !== null)
        parseBigintString(observation.amountMinor);
      const existing =
        await sql`SELECT id,payload_hash FROM performance_metric_revisions
        WHERE workspace_id=${input.workspaceId} AND source_id=${input.sourceId} AND logical_key=${observation.logicalKey} AND revision_key=${observation.revisionKey} FOR UPDATE`;
      if (existing.length) {
        if (existing[0].payload_hash !== observation.payloadHash)
          throw new PerformanceError(
            "CONFLICT",
            "Provider revision has conflicting content",
            409,
          );
        continue;
      }
      const [revision] = await sql`INSERT INTO performance_metric_revisions
        (workspace_id,source_id,logical_key,revision_key,revision_order,payload_hash,metric,definition_version,interval_start,interval_end,observation_kind,value,amount_minor,currency,dimensions,provider_as_of)
        VALUES(${input.workspaceId},${input.sourceId},${observation.logicalKey},${observation.revisionKey},${observation.revisionOrder},${observation.payloadHash},${observation.metric},${observation.definitionVersion},${new Date(observation.intervalStart)},${new Date(observation.intervalEnd)},${observation.kind},${observation.value},${observation.amountMinor},${observation.currency},${sql.json(observation.dimensions)},${new Date(observation.providerAsOf)}) RETURNING id`;
      const [head] =
        await sql`SELECT revision_order FROM performance_metric_heads WHERE workspace_id=${input.workspaceId} AND source_id=${input.sourceId} AND logical_key=${observation.logicalKey} FOR UPDATE`;
      if (!head) {
        await sql`INSERT INTO performance_metric_heads(workspace_id,source_id,logical_key,revision_id,revision_order)
          VALUES(${input.workspaceId},${input.sourceId},${observation.logicalKey},${revision.id},${observation.revisionOrder})`;
      } else if (observation.revisionOrder === Number(head.revision_order)) {
        throw new PerformanceError(
          "CONFLICT",
          "Provider revision ordering is ambiguous",
          409,
        );
      } else if (observation.revisionOrder > Number(head.revision_order)) {
        correction = true;
        await sql`UPDATE performance_metric_heads SET revision_id=${revision.id},revision_order=${observation.revisionOrder},updated_at=now()
          WHERE workspace_id=${input.workspaceId} AND source_id=${input.sourceId} AND logical_key=${observation.logicalKey}`;
        await sql`DELETE FROM performance_coverage_segments WHERE workspace_id=${input.workspaceId} AND source_id=${input.sourceId}
          AND metric=${observation.metric} AND definition_version=${observation.definitionVersion}
          AND dimensions_hash=${hash(observation.dimensions)} AND interval_start < ${new Date(observation.intervalEnd)} AND interval_end > ${new Date(observation.intervalStart)}`;
        await sql`UPDATE performance_learnings SET status='stale',updated_at=now(),evidence_epoch=evidence_epoch+1
          WHERE workspace_id=${input.workspaceId} AND evidence_revision_ids && ARRAY(SELECT id FROM performance_metric_revisions
            WHERE workspace_id=${input.workspaceId} AND source_id=${input.sourceId} AND logical_key=${observation.logicalKey})`;
      }
    }
    for (const segment of input.page.coverage) {
      if (
        Date.parse(segment.start) >= Date.parse(segment.end) ||
        Date.parse(segment.end) <= new Date(run[0].range_start).getTime() ||
        Date.parse(segment.start) >= new Date(run[0].range_end).getTime()
      ) {
        throw new PerformanceError(
          "VALIDATION",
          "Provider coverage exceeded the requested range",
          400,
        );
      }
      const dimensionsHash = hash(segment.dimensions);
      await sql`INSERT INTO performance_sync_coverage_staging
        (workspace_id,run_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end,complete,baseline_available)
        VALUES(${input.workspaceId},${input.runId},${input.sourceId},${segment.metric},${segment.definitionVersion},${dimensionsHash},${new Date(segment.start)},${new Date(segment.end)},${segment.complete && !correction},${segment.baselineAvailable})
        ON CONFLICT(workspace_id,run_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end)
        DO UPDATE SET complete=performance_sync_coverage_staging.complete AND EXCLUDED.complete,baseline_available=performance_sync_coverage_staging.baseline_available AND EXCLUDED.baseline_available`;
    }
    if (input.page.cursor) {
      await sql`UPDATE performance_sync_runs SET cursor=${sql.json(input.page.cursor)},lease_until=now()+interval '60 seconds',updated_at=now()
        WHERE workspace_id=${input.workspaceId} AND id=${input.runId} AND lease_fence=${input.fence} AND status='running'`;
      return {
        status: "running",
        nextCursor: input.page.cursor,
        corrected: correction,
      };
    }
    const staged =
      await sql`SELECT metric,definition_version,dimensions_hash,interval_start,interval_end,complete,baseline_available,verified_at,source_id
      FROM performance_sync_coverage_staging WHERE workspace_id=${input.workspaceId} AND run_id=${input.runId} AND source_id=${input.sourceId}`;
    const capability = source.capabilities as { metrics?: string[] };
    const supportedMetrics = Array.isArray(capability.metrics)
      ? capability.metrics
      : [];
    const fullRange =
      input.page.rangeComplete &&
      input.page.completeThrough !== null &&
      Date.parse(input.page.completeThrough) >=
        new Date(run[0].range_end).getTime();
    const metricComplete =
      supportedMetrics.length > 0 &&
      supportedMetrics.every((metric) => {
        const metricSegments = staged.filter(
          (row) => row.metric === metric && row.dimensions_hash === hash({}),
        );
        return (
          assessCoverage({
            from: new Date(run[0].range_start),
            to: new Date(run[0].range_end),
            sources: [input.sourceId],
            segments: metricSegments as never,
            metric,
          }).state === "complete"
        );
      });
    for (const segment of staged)
      await sql`INSERT INTO performance_coverage_segments
      (workspace_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end,revision_epoch,verified_at,complete,baseline_available)
      VALUES(${input.workspaceId},${input.sourceId},${segment.metric},${segment.definition_version},${segment.dimensions_hash},${segment.interval_start},${segment.interval_end},
        ${Number(run[0].fetch_generation)},${segment.verified_at},${segment.complete},${segment.baseline_available})`;
    await sql`DELETE FROM performance_sync_coverage_staging WHERE workspace_id=${input.workspaceId} AND run_id=${input.runId}`;
    const nextStatus =
      fullRange && metricComplete && !correction ? "succeeded" : "partial";
    await sql`UPDATE performance_sync_runs SET cursor=NULL,status=${nextStatus},lease_until=NULL,updated_at=now()
      WHERE workspace_id=${input.workspaceId} AND id=${input.runId} AND lease_fence=${input.fence} AND status='running'`;
    return {
      status: nextStatus,
      nextCursor: input.page.cursor,
      corrected: correction,
    };
  });
}

export async function getConsent(context: PerformanceActorContext) {
  const [row] =
    await performanceSql`SELECT enabled,generation,changed_at FROM performance_attribution_consent WHERE workspace_id=${context.workspaceId}`;
  return row
    ? {
        enabled: row.enabled,
        generation: String(row.generation),
        changedAt: row.changed_at,
      }
    : { enabled: false, generation: "0", changedAt: null };
}

export async function updateConsent(
  context: PerformanceActorContext,
  enabled: boolean,
) {
  return performanceSql.begin(async (sql) => {
    const [consent] =
      await sql`INSERT INTO performance_attribution_consent(workspace_id,enabled,generation,changed_by)
      VALUES(${context.workspaceId},false,0,${context.actorId}) ON CONFLICT(workspace_id) DO UPDATE SET updated_at=now()
      RETURNING enabled,generation`;
    if (Boolean(consent.enabled) === enabled)
      return {
        enabled: Boolean(consent.enabled),
        generation: String(consent.generation),
        changed: false,
      };
    const generation = Number(consent.generation) + 1;
    const [updated] =
      await sql`UPDATE performance_attribution_consent SET enabled=${enabled},generation=${generation},changed_by=${context.actorId},changed_at=now(),updated_at=now()
      WHERE workspace_id=${context.workspaceId} RETURNING enabled,generation`;
    if (!enabled) {
      await sql`INSERT INTO performance_consent_jobs(workspace_id,generation,job_kind,status)
        VALUES(${context.workspaceId},${generation},'erase_linkage','queued') ON CONFLICT DO NOTHING`;
      await sql`DELETE FROM performance_attribution_jobs WHERE workspace_id=${context.workspaceId}`;
      await sql`UPDATE performance_attribution_results SET state='disabled',touchpoint_id=NULL,input_hash=${hash({ state: "disabled", generation })},consent_generation=${generation}
        WHERE workspace_id=${context.workspaceId}`;
      await sql`UPDATE performance_attribution_heads h SET result_id=r.id,calculation_version=r.calculation_version,updated_at=now()
        FROM performance_attribution_results r WHERE h.workspace_id=${context.workspaceId} AND r.workspace_id=h.workspace_id AND r.id=h.result_id`;
      await sql`UPDATE performance_conversion_revisions SET token_hash=NULL,token_namespace_id=NULL WHERE workspace_id=${context.workspaceId}`;
      await sql`UPDATE performance_history_coverage SET purged_gap=true,complete=false,verified_at=now()
        WHERE workspace_id=${context.workspaceId}`;
      await sql`DELETE FROM performance_touchpoints WHERE workspace_id=${context.workspaceId}`;
      await sql`DELETE FROM performance_history_coverage WHERE workspace_id=${context.workspaceId}`;
      await sql`DELETE FROM performance_token_history_epochs WHERE workspace_id=${context.workspaceId}`;
      await sql`UPDATE performance_learnings SET status='stale',updated_at=now(),evidence_epoch=evidence_epoch+1 WHERE workspace_id=${context.workspaceId}`;
    }
    await sql`INSERT INTO performance_consent_jobs(workspace_id,generation,job_kind,status)
      VALUES(${context.workspaceId},${generation},'recompute_attribution','queued') ON CONFLICT DO NOTHING`;
    return {
      enabled: Boolean(updated.enabled),
      generation: String(updated.generation),
      changed: true,
    };
  });
}

export async function computeLearning(
  context: PerformanceActorContext,
  input: {
    from: Date;
    to: Date;
    platform: string;
    dimension: "campaignId" | "formatId" | "avatarId";
  },
) {
  const dimensionColumn = input.dimension;
  const rows = await performanceSql.unsafe(
    `SELECT r.id,r.metric,r.definition_version,r.value,r.interval_start,r.interval_end,r.dimensions,
      s.provider,r.source_id
    FROM performance_metric_heads h JOIN performance_metric_revisions r ON r.workspace_id=h.workspace_id AND r.id=h.revision_id
    JOIN performance_sources s ON s.workspace_id=r.workspace_id AND s.id=r.source_id
    WHERE r.workspace_id=$1 AND s.provider=$2 AND r.interval_start >= $3 AND r.interval_end <= $4
      AND r.observation_kind='interval' AND r.metric IN ('impressions','likes','comments')`,
    [context.workspaceId, input.platform, input.from, input.to],
  );
  const byCandidate = new Map<
    string,
    {
      impressions: bigint;
      engagements: bigint;
      ids: string[];
      definitions: Set<string>;
      starts: number[];
      ends: number[];
    }
  >();
  for (const row of rows) {
    const dims = row.dimensions as Record<string, string | null>;
    const candidate = dims[dimensionColumn];
    if (!candidate) continue;
    const current = byCandidate.get(candidate) ?? {
      impressions: BigInt("0"),
      engagements: BigInt("0"),
      ids: [],
      definitions: new Set<string>(),
      starts: [],
      ends: [],
    };
    if (row.metric === "impressions")
      current.impressions += BigInt(row.value ?? 0);
    else current.engagements += BigInt(row.value ?? 0);
    current.ids.push(row.id);
    current.definitions.add(`${row.metric}:${row.definition_version}`);
    current.starts.push(new Date(row.interval_start).getTime());
    current.ends.push(new Date(row.interval_end).getTime());
    byCandidate.set(candidate, current);
  }
  const candidates = [...byCandidate].map(([id, value]) => ({ id, ...value }));
  const comparable = candidates.every(
    (candidate) =>
      candidate.definitions.size === candidates[0]?.definitions.size &&
      [...candidate.definitions].sort().join("|") ===
        [...(candidates[0]?.definitions ?? [])].sort().join("|"),
  );
  const overlap = rows.some((row, i) =>
    rows.some(
      (other, j) =>
        i < j &&
        row.metric === other.metric &&
        row.source_id === other.source_id &&
        new Date(row.interval_start).getTime() <
          new Date(other.interval_end).getTime() &&
        new Date(other.interval_start).getTime() <
          new Date(row.interval_end).getTime(),
    ),
  );
  const coverage =
    await performanceSql`SELECT COUNT(*)::int AS count,BOOL_AND(complete) AS complete,MIN(verified_at) AS oldest
    FROM performance_coverage_segments WHERE workspace_id=${context.workspaceId} AND metric IN ('impressions','likes','comments')
      AND interval_start >= ${input.from} AND interval_end <= ${input.to}`;
  const covered =
    Number(coverage[0].count) > 0 &&
    coverage[0].complete &&
    Date.now() - new Date(coverage[0].oldest).getTime() <= 86400000;
  const sorted = candidates
    .filter(
      (c) => c.impressions >= BigInt("1000") && c.engagements >= BigInt("20"),
    )
    .sort((a, b) => {
      const left = a.engagements * b.impressions,
        right = b.engagements * a.impressions;
      return left === right ? a.id.localeCompare(b.id) : left > right ? -1 : 1;
    });
  const ready = covered && comparable && !overlap && sorted.length >= 2;
  const winner = ready ? sorted[0] : null;
  const denominator = winner?.impressions.toString() ?? null;
  const numerator = winner?.engagements.toString() ?? null;
  const evidenceIds = [
    ...new Set(candidates.flatMap((candidate) => candidate.ids)),
  ];
  const evidenceHash = hash({
    evidenceIds: evidenceIds.sort(),
    from: input.from.toISOString(),
    to: input.to.toISOString(),
    platform: input.platform,
    dimensionColumn,
  });
  const query = {
    ...input,
    dimensionColumn,
    candidates: candidates.map(({ id, impressions, engagements }) => ({
      id,
      impressions: impressions.toString(),
      engagements: engagements.toString(),
    })),
    winner: winner?.id ?? null,
    label: "heuristic; not causal or statistical proof",
  };
  const [learning] =
    await performanceSql`INSERT INTO performance_learnings(workspace_id,canonical_query,policy_version,evidence_revision_ids,evidence_hash,numerator,denominator,status)
    VALUES(${context.workspaceId},${performanceSql.json(query)},'heuristic-v1',(${performanceSql.array(evidenceIds)})::uuid[],${evidenceHash},${numerator},${denominator},${ready ? "ready" : "insufficient"}) RETURNING id,status,computed_at,evidence_hash,numerator,denominator`;
  return {
    ...learning,
    evidence: {
      candidateCount: candidates.length,
      winner: winner?.id ?? null,
      label: "heuristic; not causal or statistical proof",
    },
    query,
  };
}

export async function listLearnings(context: PerformanceActorContext) {
  return performanceSql`SELECT id,canonical_query,policy_version,evidence_hash,numerator,denominator,status,computed_at
    FROM performance_learnings WHERE workspace_id=${context.workspaceId} ORDER BY computed_at DESC LIMIT 100`;
}

export async function listDecisions(context: PerformanceActorContext) {
  return performanceSql`SELECT d.id,d.learning_id,d.state,d.version,d.created_at,d.updated_at,o.status AS handoff_status,o.acknowledgment_id,o.sanitized_error
    FROM performance_decisions d LEFT JOIN performance_handoff_outbox o ON o.workspace_id=d.workspace_id AND o.decision_id=d.id
    WHERE d.workspace_id=${context.workspaceId} ORDER BY d.updated_at DESC LIMIT 100`;
}

export async function proposeDecision(
  context: PerformanceActorContext,
  learningId: string,
) {
  const rows =
    await performanceSql`INSERT INTO performance_decisions(workspace_id,learning_id,actor_id)
    SELECT ${context.workspaceId},l.id,${context.actorId} FROM performance_learnings l
    WHERE l.workspace_id=${context.workspaceId} AND l.id=${learningId} AND l.status='ready'
    RETURNING id,learning_id,state,version,created_at`;
  if (!rows.length)
    throw new PerformanceError("NOT_FOUND", "Ready learning not found", 404);
  return rows[0];
}

export async function transitionDecision(
  context: PerformanceActorContext,
  decisionId: string,
  expectedVersion: number,
  nextState: "accepted" | "dismissed",
) {
  return performanceSql.begin(async (sql) => {
    const [decision] =
      await sql`SELECT d.id,d.learning_id,d.state,d.version,l.status AS learning_status,l.evidence_hash,l.canonical_query,l.computed_at
      FROM performance_decisions d JOIN performance_learnings l ON l.workspace_id=d.workspace_id AND l.id=d.learning_id
      WHERE d.workspace_id=${context.workspaceId} AND d.id=${decisionId} FOR UPDATE OF d,l`;
    if (!decision)
      throw new PerformanceError("NOT_FOUND", "Decision not found", 404);
    if (Number(decision.version) !== expectedVersion)
      throw new PerformanceError("CONFLICT", "Decision version changed", 409);
    if (decision.state !== "proposed")
      throw new PerformanceError(
        "CONFLICT",
        "Decision is already terminal",
        409,
      );
    if (
      decision.learning_status !== "ready" ||
      Date.now() - new Date(decision.computed_at).getTime() > 86400000
    )
      throw new PerformanceError("CONFLICT", "Learning evidence is stale", 409);
    if (nextState === "dismissed") {
      const [row] =
        await sql`UPDATE performance_decisions SET state='dismissed',version=version+1,updated_at=now()
        WHERE workspace_id=${context.workspaceId} AND id=${decisionId} RETURNING id,state,version`;
      return row;
    }
    const [row] =
      await sql`UPDATE performance_decisions SET state='accepted',version=version+1,updated_at=now()
      WHERE workspace_id=${context.workspaceId} AND id=${decisionId} RETURNING id,state,version`;
    const requestKey = `performance:${context.workspaceId}:${decisionId}`;
    const payload = {
      kind: "draft_recommendation",
      learningId: decision.learning_id,
      evidenceHash: decision.evidence_hash,
      suggestion: decision.canonical_query,
    };
    await sql`INSERT INTO performance_handoff_outbox(workspace_id,decision_id,request_key,payload,evidence_hash,authorization_version)
      VALUES(${context.workspaceId},${decisionId},${requestKey},${sql.json(payload)},${decision.evidence_hash},${context.membershipVersion})`;
    return row;
  });
}

export async function claimOutboxBatch(limit = 10, leaseSeconds = 60) {
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    !Number.isInteger(leaseSeconds) ||
    leaseSeconds < 10 ||
    leaseSeconds > 300
  )
    throw new Error("invalid worker bounds");
  return performanceSql.begin(
    async (sql) => sql`
    WITH candidates AS (SELECT id FROM performance_handoff_outbox WHERE status='queued' OR (status='running' AND lease_until < now())
      ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT ${limit})
    UPDATE performance_handoff_outbox o SET status='running',attempts=o.attempts+1,lease_until=now()+(${leaseSeconds} * interval '1 second'),updated_at=now()
      FROM candidates c WHERE o.id=c.id RETURNING o.id,o.workspace_id,o.decision_id,o.request_key,o.payload,o.evidence_hash,o.authorization_version,o.attempts
  `,
  );
}
