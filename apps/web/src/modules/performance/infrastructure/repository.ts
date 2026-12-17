import { createHash, createHmac } from "node:crypto";
import { appendAudit } from "@/lib/audit";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { userId, workspaceId } from "@/modules/identity/domain/ids";
import {
  attributeLastClick,
  clickWindowStillRetained,
  isAttributionHistoryComplete,
} from "../domain/attribution";
import {
  type PerformanceActorContext,
  type PerformanceConsentPurgeStatus,
  type PerformanceConsentState,
  PerformanceError,
  type PerformancePlanningDestination,
  type PlanningHandoffPort,
} from "../domain/contracts";
import { cumulativeBoundaryDelta } from "../domain/cumulative";
import {
  type CandidateExclusion,
  type ComparisonIssue,
  minimumEngagements,
  minimumImpressions,
} from "../domain/learning-comparison";
import { assertImportTime, parseBigintString } from "../domain/validation";
import {
  consentJobQueryBudget,
  remainingConsentJobBudget,
} from "./consent-job-budget";
import type { ConsentJobLease } from "./consent-jobs";
import {
  type PerformanceQuery,
  performanceBigInt,
  performanceDate,
  performanceString,
  withPerformanceTx,
} from "./database";
import { createDefaultMetricsRuntime } from "./metrics-runtime";
import {
  pendingDraftReview,
  pendingReceipts,
  planningDraftCommand,
} from "./planning-handoff-review";
import "./audit-registration";
import type { ProviderPage } from "./provider-adapter";

const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const LEARNING_FRESHNESS_MS = 24 * 60 * 60 * 1000;
function learningExpired(computedAt: unknown, now = Date.now()): boolean {
  return now - performanceDate(computedAt).getTime() > LEARNING_FRESHNESS_MS;
}

type ImportBatchResult = {
  accepted: number;
  outcomes: Array<{ sourceEventId: string; status: string }>;
};

function parseImportBatchResult(value: unknown): ImportBatchResult {
  if (
    typeof value !== "object" ||
    value === null ||
    !("accepted" in value) ||
    !Number.isSafeInteger(value.accepted) ||
    !("outcomes" in value) ||
    !Array.isArray(value.outcomes) ||
    value.outcomes.some(
      (outcome) =>
        typeof outcome !== "object" ||
        outcome === null ||
        !("sourceEventId" in outcome) ||
        typeof outcome.sourceEventId !== "string" ||
        !("status" in outcome) ||
        typeof outcome.status !== "string",
    )
  )
    throw new PerformanceError(
      "UPSTREAM_FAILED",
      "Stored import result is malformed",
      500,
    );
  return value as ImportBatchResult;
}
async function appendImportAudit(
  context: PerformanceActorContext,
  action:
    | "performance.conversion.imported"
    | "performance.touchpoint.imported"
    | "performance.adjustment.imported",
  sourceId: string,
  accepted: number,
) {
  if (!context.transaction) return;
  await appendAudit(context.transaction, {
    workspaceId: workspaceId(context.workspaceId),
    actorUserId: userId(context.actorId),
    actorKind: "user",
    action,
    targetType: "performance_source",
    targetId: sourceId,
    metadata: { accepted },
  });
}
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
  sql: PerformanceQuery,
  workspaceId: string,
  initiatorUserId: string,
  namespaceId: string,
  tokenHash: string,
  clickedAt: Date,
  through: Date = new Date(clickedAt.getTime() + 7 * 86400000),
) {
  const rows =
    await sql`SELECT h.source_id,h.source_event_id FROM performance_conversion_heads h
    JOIN performance_conversion_revisions r ON r.workspace_id=h.workspace_id AND r.id=h.revision_id
    WHERE r.workspace_id=${workspaceId} AND r.token_namespace_id=${namespaceId} AND r.token_hash=${tokenHash}
      AND r.occurred_at >= ${clickedAt} AND r.occurred_at <= ${through}`;
  for (const row of rows)
    await sql`INSERT INTO performance_attribution_jobs(workspace_id,initiator_user_id,namespace_id,token_hash,source_id,source_event_id)
    VALUES(${workspaceId},${initiatorUserId},${namespaceId},${tokenHash},${row.source_id},${row.source_event_id})
    ON CONFLICT(workspace_id,source_id,source_event_id) DO UPDATE SET initiator_user_id=EXCLUDED.initiator_user_id,state='queued',next_attempt_at=now()`;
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
      if (start < cursor || end > input.to.getTime())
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

function workerQueryBudget(
  query: PerformanceQuery,
  deadline?: number,
): PerformanceQuery {
  return deadline === undefined
    ? query
    : consentJobQueryBudget(query, deadline);
}

async function currentReadSourceIds(
  context: PerformanceActorContext,
  ids: readonly string[],
): Promise<string[]> {
  if (!context.workspaceContext) return [...ids];
  if (ids.length === 0) return [];
  return createDefaultMetricsRuntime().store.validCurrentSourceIds(
    context,
    ids,
  );
}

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
  return withPerformanceTx(context.transaction, async (sql) => {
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
    const sources = await sql.unsafe(
      `SELECT id,workspace_id,provider,state,capabilities FROM performance_sources WHERE ${sourceConditions.join(" AND ")}`,
      sourceParams,
    );
    const sourceIds = await currentReadSourceIds(
      context,
      sources.map((source) => String(source.id)),
    );
    for (const source of sources)
      if (!sourceIds.includes(String(source.id))) source.state = "unavailable";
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
      "r.source_id = ANY($2::uuid[]) AND ((r.interval_start >= $3 AND r.interval_end <= $4) OR (r.observation_kind = 'cumulative' AND r.interval_end IN ($3,$4)))";
    const revisions = await sql.unsafe(
      `SELECT r.id, r.source_id, r.logical_key, r.metric, r.definition_version, r.interval_start, r.interval_end,
            r.observation_kind, r.counter_epoch, r.value, r.amount_minor, r.currency, r.dimensions, r.provider_as_of,
            h.revision_order
       FROM performance_metric_heads h
       JOIN performance_metric_revisions r ON r.workspace_id=h.workspace_id AND r.id=h.revision_id
      WHERE r.workspace_id=$1 AND ${sourceFilters}`,
      [context.workspaceId, sourceIds, query.from, query.to],
    );
    const rawSelected = revisions.filter((row) => {
      const dimensions = row.dimensions as Record<string, unknown>;
      return (
        (!query.formatId || dimensions.formatId === query.formatId) &&
        (!query.avatarId || dimensions.avatarId === query.avatarId) &&
        (!query.campaignId || dimensions.campaignId === query.campaignId)
      );
    });
    const selected = rawSelected.filter(
      (row) => row.observation_kind !== "cumulative",
    ) as (typeof rawSelected)[number][];
    const cumulativeSamples = new Map<string, (typeof rawSelected)[number]>();
    for (const row of rawSelected.filter(
      (item) => item.observation_kind === "cumulative",
    )) {
      const key = `${row.source_id}|${row.metric}|${row.definition_version}|${hash(row.dimensions)}`;
      if (!cumulativeSamples.has(key)) cumulativeSamples.set(key, row);
    }
    for (const sample of cumulativeSamples.values()) {
      const partition = hash(sample.dimensions);
      const boundaryRows = await sql.unsafe(
        `SELECT r.id,r.source_id,r.logical_key,r.metric,r.definition_version,r.interval_start,r.interval_end,
                r.observation_kind,r.counter_epoch,r.value,r.amount_minor,r.currency,r.dimensions,r.provider_as_of,
                h.revision_order
         FROM performance_metric_heads h
         JOIN performance_metric_revisions r ON r.workspace_id=h.workspace_id AND r.id=h.revision_id
         WHERE r.workspace_id=$1 AND r.source_id=$2 AND r.metric=$3
           AND r.observation_kind='cumulative' AND r.definition_version=$4
           AND r.interval_end IN ($5,$6)`,
        [
          context.workspaceId,
          sample.source_id,
          sample.metric,
          sample.definition_version,
          query.from,
          query.to,
        ],
      );
      const matchingBoundaries = boundaryRows.filter(
        (row) => hash(row.dimensions) === partition,
      );
      const baselineRows = matchingBoundaries.filter(
        (row) =>
          performanceDate(row.interval_end).getTime() === query.from.getTime(),
      );
      const endpointRows = matchingBoundaries.filter(
        (row) =>
          performanceDate(row.interval_end).getTime() === query.to.getTime(),
      );
      const result = cumulativeBoundaryDelta({
        metric: String(sample.metric),
        from: query.from,
        to: query.to,
        baseline:
          baselineRows.length === 1
            ? {
                intervalEnd: performanceDate(baselineRows[0].interval_end),
                counterEpoch: baselineRows[0].counter_epoch
                  ? String(baselineRows[0].counter_epoch)
                  : null,
                value:
                  baselineRows[0].value === null
                    ? null
                    : String(baselineRows[0].value),
                amountMinor:
                  baselineRows[0].amount_minor === null
                    ? null
                    : String(baselineRows[0].amount_minor),
                currency: baselineRows[0].currency
                  ? String(baselineRows[0].currency)
                  : null,
              }
            : undefined,
        endpoint:
          endpointRows.length === 1
            ? {
                intervalEnd: performanceDate(endpointRows[0].interval_end),
                counterEpoch: endpointRows[0].counter_epoch
                  ? String(endpointRows[0].counter_epoch)
                  : null,
                value:
                  endpointRows[0].value === null
                    ? null
                    : String(endpointRows[0].value),
                amountMinor:
                  endpointRows[0].amount_minor === null
                    ? null
                    : String(endpointRows[0].amount_minor),
                currency: endpointRows[0].currency
                  ? String(endpointRows[0].currency)
                  : null,
              }
            : undefined,
      });
      selected.push({
        ...sample,
        interval_start: query.from,
        interval_end: query.to,
        observation_kind: "interval",
        value: result.value,
        amount_minor: result.amountMinor,
        currency: result.currency ?? sample.currency,
        cumulativeBoundaryUnavailable:
          result.value === null && result.amountMinor === null,
        cumulativeBoundaryRevisions: {
          baseline:
            baselineRows.length === 1 ? String(baselineRows[0].id) : null,
          endpoint:
            endpointRows.length === 1 ? String(endpointRows[0].id) : null,
        },
      });
    }
    const overlap = selected.some((row, index) =>
      selected.some(
        (other, otherIndex) =>
          index < otherIndex &&
          row.metric === other.metric &&
          row.source_id === other.source_id &&
          row.definition_version === other.definition_version &&
          JSON.stringify(row.dimensions) === JSON.stringify(other.dimensions) &&
          performanceDate(row.interval_start).getTime() <
            performanceDate(other.interval_end).getTime() &&
          performanceDate(other.interval_start).getTime() <
            performanceDate(row.interval_end).getTime(),
      ),
    );
    const segmentRows = await sql.unsafe(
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
          (source.capabilities as { metrics: string[] }).metrics.includes(
            metric,
          ),
      );
      if (!supported.length)
        return {
          metric,
          state: "unsupported",
          verifiedAt: null,
          sources: [],
        };
      const perSource = supported.map((source) => {
        const sourceId = performanceString(source.id);
        const sourceMetric = selected.filter(
          (row) => row.source_id === sourceId && row.metric === metric,
        );
        const definitions = [
          ...new Set(
            sourceMetric.map((row) =>
              performanceString(row.definition_version),
            ),
          ),
        ];
        if (definitions.length !== 1)
          return { sourceId, state: "partial", verifiedAt: null };
        const partitioned = sourceMetric.some(
          (row) => JSON.stringify(row.dimensions) !== "{}",
        );
        if (partitioned)
          return { sourceId, state: "partial", verifiedAt: null };
        const sourceSegments = segmentRows.filter(
          (row) =>
            row.source_id === sourceId &&
            row.metric === metric &&
            row.definition_version === definitions[0] &&
            row.dimensions_hash === hash({}),
        );
        const cumulativeSources = new Set(
          rawSelected.some(
            (row) =>
              row.source_id === sourceId &&
              row.metric === metric &&
              row.observation_kind === "cumulative",
          )
            ? [sourceId]
            : [],
        );
        const assessed = assessCoverage({
          from: query.from,
          to: query.to,
          sources: [sourceId],
          segments: sourceSegments as never,
          metric,
          cumulativeSources,
        });
        const cumulativeBoundaryUnavailable = sourceMetric.some(
          (row) => row.cumulativeBoundaryUnavailable === true,
        );
        if (cumulativeBoundaryUnavailable && assessed.state === "complete")
          return {
            sourceId,
            state: "partial",
            verifiedAt: assessed.verifiedAt,
          };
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
      coverage.every(
        (item) => item.state === "complete" || item.state === "unsupported",
      ) && !overlap;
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
      const definitions = [
        ...new Set(values.map((row) => row.definition_version)),
      ];
      if (definitions.length > 1)
        return {
          metric,
          value: null,
          knownSubtotal: null,
          reason: "incompatible_definitions",
          definitions,
        };
      if (values.some((row) => row.cumulativeBoundaryUnavailable))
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
        (sum, row) => sum + performanceBigInt(row.value),
        BigInt("0"),
      );
      const metricComplete =
        coverage.find((item) => item.metric === metric)?.state === "complete";
      return {
        metric,
        value: metricComplete ? value.toString() : null,
        knownSubtotal: metricComplete ? null : value.toString(),
        reason: metricComplete ? null : "partial_coverage",
        definition: definitions[0] ?? null,
      };
    });
    const spendRows = selected.filter((row) => row.metric === "spend");
    const spendOverlap = spendRows.some((row, index) =>
      spendRows.some(
        (other, otherIndex) =>
          otherIndex > index &&
          row.source_id === other.source_id &&
          row.definition_version === other.definition_version &&
          JSON.stringify(row.dimensions) === JSON.stringify(other.dimensions) &&
          performanceDate(row.interval_start).getTime() <
            performanceDate(other.interval_end).getTime() &&
          performanceDate(other.interval_start).getTime() <
            performanceDate(row.interval_end).getTime(),
      ),
    );
    const spendComplete =
      coverage.find((item) => item.metric === "spend")?.state === "complete" &&
      !spendOverlap;
    const currencyTotals = [
      ...new Map(
        spendRows
          .filter((row) => row.currency)
          .map((row) => [
            `${row.currency}:${row.definition_version}`,
            {
              currency: row.currency as string,
              definition: row.definition_version,
            },
          ]),
      ).values(),
    ].map(({ currency, definition }) => {
      const rows = spendRows.filter(
        (row) =>
          row.currency === currency && row.definition_version === definition,
      );
      const hasUnknown =
        spendRows.some(
          (row) =>
            row.currency === null ||
            row.amount_minor === null ||
            row.observation_kind === "cumulative",
        ) ||
        rows.some(
          (row) =>
            row.amount_minor === null || row.observation_kind === "cumulative",
        );
      const known = rows.filter(
        (row) =>
          row.amount_minor !== null && row.observation_kind === "interval",
      );
      const subtotal = known.reduce(
        (sum, row) => sum + performanceBigInt(row.amount_minor),
        BigInt("0"),
      );
      return {
        metric: "spend",
        currency,
        amountMinor: spendComplete && !hasUnknown ? subtotal.toString() : null,
        knownSubtotalMinor:
          !spendComplete || hasUnknown ? subtotal.toString() : null,
        coverage: spendComplete ? "complete" : "partial",
        definitionVersion: definition,
      };
    });
    const series = selected.map((row) => ({
      metric: row.metric,
      from: performanceDate(row.interval_start).toISOString(),
      to: performanceDate(row.interval_end).toISOString(),
      value:
        row.observation_kind === "interval" && row.value !== null
          ? String(row.value)
          : null,
      currency: row.currency,
      amountMinor: row.amount_minor === null ? null : String(row.amount_minor),
      definition: row.definition_version,
      provenance:
        row.cumulativeBoundaryUnavailable === undefined
          ? "provider_revision"
          : "cumulative_boundary_delta",
      revision:
        row.cumulativeBoundaryRevisions === undefined
          ? String(row.revision_order)
          : null,
      boundaryRevisions: row.cumulativeBoundaryRevisions ?? null,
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
  });
}

export async function insertConversionBatch(input: {
  context: PerformanceActorContext;
  sourceId: string;
  namespaceId: string | null;
  consentGeneration: number;
  attributionAllowed: boolean;
  items: ConversionImport[];
  idempotencyKey: string;
}): Promise<ImportBatchResult> {
  const requestHash = hash({
    sourceId: input.sourceId,
    namespaceId: input.namespaceId,
    items: requestSafeConversions(input.items, input.namespaceId),
  });
  return withPerformanceTx(input.context.transaction, async (sql) => {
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
      if (existingKey[0].status === "committed")
        return parseImportBatchResult(existingKey[0].result);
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
    const [source] =
      await sql`SELECT id,token_namespace_id FROM performance_sources WHERE workspace_id=${input.context.workspaceId} AND id=${input.sourceId} AND state='active' FOR SHARE`;
    if (!source || source.token_namespace_id !== input.namespaceId)
      throw new PerformanceError("NOT_FOUND", "Source not found", 404);
    const outcomes: { sourceEventId: string; status: string }[] = [];
    for (const item of input.items) {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.context.workspaceId}:conversion:${input.sourceId}:${item.sourceEventId}`},0))`;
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
      assertImportTime(item.occurredAt);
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
      if (item.revision > Number(head?.revision ?? -1)) {
        if (tokenHash && input.namespaceId) {
          await sql`INSERT INTO performance_token_history_epochs(workspace_id,namespace_id,token_hash,consent_generation)
            VALUES(${input.context.workspaceId},${input.namespaceId},${tokenHash},${input.consentGeneration})
            ON CONFLICT(workspace_id,namespace_id,token_hash) DO UPDATE SET epoch=performance_token_history_epochs.epoch+1,updated_at=now()`;
        }
        await sql`INSERT INTO performance_attribution_jobs(workspace_id,initiator_user_id,namespace_id,token_hash,source_id,source_event_id)
          VALUES(${input.context.workspaceId},${input.context.actorId},${tokenHash ? input.namespaceId : null},${tokenHash},${input.sourceId},${item.sourceEventId})
          ON CONFLICT(workspace_id,source_id,source_event_id) DO UPDATE SET
            initiator_user_id=EXCLUDED.initiator_user_id,namespace_id=EXCLUDED.namespace_id,token_hash=EXCLUDED.token_hash,state='queued',next_attempt_at=now()`;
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
    await appendImportAudit(
      input.context,
      "performance.conversion.imported",
      input.sourceId,
      outcomes.filter((outcome) => outcome.status === "current").length,
    );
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
    sourceId: input.sourceId,
    namespaceId: input.namespaceId,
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
  return withPerformanceTx(input.context.transaction, async (sql) => {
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
        if (existing) {
          await sql`INSERT INTO performance_token_history_epochs(workspace_id,namespace_id,token_hash,consent_generation)
            VALUES(${input.context.workspaceId},${performanceString(existing.namespace_id)},${existing.token_hash},${input.consentGeneration})
            ON CONFLICT(workspace_id,namespace_id,token_hash) DO UPDATE SET epoch=performance_token_history_epochs.epoch+1,updated_at=now()`;
          await sql`UPDATE performance_history_coverage SET complete=false,verified_at=now()
            WHERE workspace_id=${input.context.workspaceId} AND namespace_id=${performanceString(existing.namespace_id)} AND token_hash=${existing.token_hash}
              AND interval_start <= ${performanceDate(existing.clicked_at)} AND interval_end >= ${performanceDate(existing.clicked_at)}`;
          await enqueueAffectedAttributions(
            sql,
            input.context.workspaceId,
            input.context.actorId,
            performanceString(existing.namespace_id),
            performanceString(existing.token_hash),
            performanceDate(existing.clicked_at),
          );
          await sql`DELETE FROM performance_touchpoints WHERE workspace_id=${input.context.workspaceId} AND id=${existing.id}`;
        }
        await sql`INSERT INTO performance_token_history_epochs(workspace_id,namespace_id,token_hash,consent_generation)
          VALUES(${input.context.workspaceId},${input.namespaceId},${tokenHash},${input.consentGeneration})
          ON CONFLICT(workspace_id,namespace_id,token_hash) DO UPDATE SET epoch=performance_token_history_epochs.epoch+1,updated_at=now()`;
        await sql`UPDATE performance_history_coverage SET complete=false,purged_gap=true,verified_at=now()
          WHERE workspace_id=${input.context.workspaceId} AND namespace_id=${input.namespaceId} AND token_hash=${tokenHash}
            AND interval_start <= ${item.clickedAt} AND interval_end >= ${item.clickedAt}`;
        await enqueueAffectedAttributions(
          sql,
          input.context.workspaceId,
          input.context.actorId,
          input.namespaceId,
          tokenHash,
          item.clickedAt,
        );
        continue;
      }
      if (
        existing &&
        (existing.token_hash !== tokenHash ||
          performanceDate(existing.clicked_at).getTime() !==
            item.clickedAt.getTime())
      ) {
        await sql`INSERT INTO performance_token_history_epochs(workspace_id,namespace_id,token_hash,consent_generation)
          VALUES(${input.context.workspaceId},${performanceString(existing.namespace_id)},${existing.token_hash},${input.consentGeneration})
          ON CONFLICT(workspace_id,namespace_id,token_hash) DO UPDATE SET epoch=performance_token_history_epochs.epoch+1,updated_at=now()`;
        await sql`UPDATE performance_history_coverage SET complete=false,verified_at=now()
          WHERE workspace_id=${input.context.workspaceId} AND namespace_id=${performanceString(existing.namespace_id)} AND token_hash=${existing.token_hash}
            AND interval_start <= ${performanceDate(existing.clicked_at)} AND interval_end >= ${performanceDate(existing.clicked_at)}`;
        await enqueueAffectedAttributions(
          sql,
          input.context.workspaceId,
          input.context.actorId,
          performanceString(existing.namespace_id),
          performanceString(existing.token_hash),
          performanceDate(existing.clicked_at),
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
        input.context.actorId,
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
      const [priorCoverage] =
        await sql`SELECT closed_through,complete,purged_gap FROM performance_history_coverage
          WHERE workspace_id=${input.context.workspaceId} AND namespace_id=${input.namespaceId}
            AND token_hash=${tokenHash} AND interval_start=${segment.start}
            AND interval_end=${segment.end} FOR UPDATE`;
      const preservedPurgedGap = Boolean(priorCoverage?.purged_gap);
      const effectiveComplete = segment.complete && !preservedPurgedGap;
      const sameEvidence = Boolean(
        priorCoverage &&
          performanceDate(priorCoverage.closed_through).getTime() ===
            segment.closedThrough.getTime() &&
          Boolean(priorCoverage.complete) === effectiveComplete &&
          Boolean(priorCoverage.purged_gap) === preservedPurgedGap,
      );
      const currentEpoch = sameEvidence
        ? Number(epoch.epoch)
        : Number(
            (
              await sql`UPDATE performance_token_history_epochs SET epoch=epoch+1,updated_at=now()
                WHERE workspace_id=${input.context.workspaceId} AND namespace_id=${input.namespaceId}
                  AND token_hash=${tokenHash} RETURNING epoch`
            )[0].epoch,
          );
      await sql`INSERT INTO performance_history_coverage(workspace_id,namespace_id,token_hash,interval_start,interval_end,closed_through,complete,purged_gap,verified_at,epoch)
        VALUES(${input.context.workspaceId},${input.namespaceId},${tokenHash},${segment.start},${segment.end},${segment.closedThrough},${effectiveComplete},${preservedPurgedGap},now(),${currentEpoch})
        ON CONFLICT(workspace_id,namespace_id,token_hash,interval_start,interval_end) DO UPDATE SET
          closed_through=EXCLUDED.closed_through,complete=EXCLUDED.complete,
          purged_gap=EXCLUDED.purged_gap,verified_at=EXCLUDED.verified_at,epoch=EXCLUDED.epoch`;
      await enqueueAffectedAttributions(
        sql,
        input.context.workspaceId,
        input.context.actorId,
        input.namespaceId,
        tokenHash,
        segment.start,
        segment.end,
      );
    }
    const result = { accepted, coverageSegments: input.coverage.length };
    await sql`UPDATE performance_request_keys SET status='committed',result=${sql.json(result)},updated_at=now()
      WHERE workspace_id=${input.context.workspaceId} AND actor_id=${input.context.actorId}
        AND operation='touchpoints.import' AND idempotency_key=${input.idempotencyKey}`;
    await appendImportAudit(
      input.context,
      "performance.touchpoint.imported",
      input.sourceId,
      accepted,
    );
    return result;
  });
}

export async function readConversions(
  context: PerformanceActorContext,
  from: Date,
  to: Date,
) {
  return withPerformanceTx(context.transaction, (sql) =>
    sql.unsafe(
      `SELECT r.source_event_id,r.conversion_type,r.occurred_at,r.amount_minor,r.currency,
      CASE WHEN adj.currency_mismatch_count=0 THEN COALESCE(adj.adjustment_minor,0)::text ELSE NULL END AS adjustment_minor,
      CASE WHEN r.amount_minor IS NULL OR adj.currency_mismatch_count > 0 THEN NULL
        ELSE (r.amount_minor + COALESCE(adj.adjustment_minor,0))::text END AS net_amount_minor,
      CASE WHEN NOT COALESCE(c.enabled,false) THEN 'disabled'
        WHEN a.id IS NULL OR r.token_hash IS NULL OR a.consent_generation<>COALESCE(c.generation,0)
          OR a.history_epoch<>COALESCE(e.epoch,0)
          OR r.occurred_at + interval '1 day' <= now() THEN 'unknown_history'
        ELSE a.state END AS attribution_state
    FROM performance_conversion_heads h
    JOIN performance_conversion_revisions r ON r.workspace_id=h.workspace_id AND r.id=h.revision_id
    LEFT JOIN LATERAL (SELECT sum(latest.amount_minor) AS adjustment_minor,
        count(*) FILTER (WHERE latest.currency <> r.currency) AS currency_mismatch_count
      FROM (SELECT DISTINCT ON (x.source_id,x.source_event_id) x.amount_minor,x.currency
        FROM performance_conversion_adjustments x WHERE x.workspace_id=h.workspace_id AND x.source_id=h.source_id
          AND x.conversion_source_event_id=h.source_event_id
        ORDER BY x.source_id,x.source_event_id,x.revision DESC) latest) adj ON true
    LEFT JOIN performance_attribution_heads ah ON ah.workspace_id=h.workspace_id AND ah.source_id=h.source_id AND ah.source_event_id=h.source_event_id
    LEFT JOIN performance_attribution_results a ON a.workspace_id=ah.workspace_id AND a.id=ah.result_id AND a.conversion_revision_id=h.revision_id
    LEFT JOIN performance_token_history_epochs e ON e.workspace_id=r.workspace_id
      AND e.namespace_id=r.token_namespace_id AND e.token_hash=r.token_hash
    LEFT JOIN performance_attribution_consent c ON c.workspace_id=h.workspace_id
      WHERE h.workspace_id=$1 AND r.occurred_at >= $2 AND r.occurred_at < $3 ORDER BY r.occurred_at DESC LIMIT 100`,
      [context.workspaceId, from, to],
    ),
  );
}

/** Apply an owner-verified revenue-only revision to an existing conversion. */
export async function insertAdjustmentBatch(input: {
  context: PerformanceActorContext;
  sourceId: string;
  items: readonly {
    sourceEventId: string;
    conversionSourceEventId: string;
    revision: number;
    amountMinor: string;
    currency: string;
    reason: "refund" | "correction" | "chargeback";
  }[];
  idempotencyKey: string;
}): Promise<ImportBatchResult> {
  const payloadHash = hash({ sourceId: input.sourceId, items: input.items });
  return withPerformanceTx(input.context.transaction, async (sql) => {
    const operation = "conversions.adjustments.import";
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.context.workspaceId}:${operation}:${input.context.actorId}:${input.idempotencyKey}`},0))`;
    const [oldKey] =
      await sql`SELECT payload_hash,result,status FROM performance_request_keys
      WHERE workspace_id=${input.context.workspaceId} AND actor_id=${input.context.actorId}
        AND operation=${operation} AND idempotency_key=${input.idempotencyKey} FOR UPDATE`;
    if (oldKey) {
      if (oldKey.payload_hash !== payloadHash)
        throw new PerformanceError(
          "CONFLICT",
          "Idempotency key payload changed",
          409,
        );
      if (oldKey.status === "committed")
        return parseImportBatchResult(oldKey.result);
      throw new PerformanceError(
        "CONFLICT",
        "Adjustment import is already in progress",
        409,
      );
    }
    await sql`INSERT INTO performance_request_keys(workspace_id,actor_id,operation,idempotency_key,payload_hash,status,expires_at)
      VALUES(${input.context.workspaceId},${input.context.actorId},${operation},${input.idempotencyKey},${payloadHash},'pending',now()+interval '24 hours')`;
    const [source] =
      await sql`SELECT id FROM performance_sources WHERE workspace_id=${input.context.workspaceId}
      AND id=${input.sourceId} AND state='active' FOR SHARE`;
    if (!source)
      throw new PerformanceError("NOT_FOUND", "Source not found", 404);
    const outcomes: { sourceEventId: string; status: string }[] = [];
    for (const item of input.items) {
      const amount = parseBigintString(item.amountMinor);
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.context.workspaceId}:conversion:${input.sourceId}:${item.sourceEventId}`},0))`;
      const [head] =
        await sql`SELECT revision_id FROM performance_conversion_heads WHERE workspace_id=${input.context.workspaceId}
        AND source_id=${input.sourceId} AND source_event_id=${item.conversionSourceEventId} FOR UPDATE`;
      if (!head)
        throw new PerformanceError("NOT_FOUND", "Conversion not found", 404);
      const [conversion] =
        await sql`SELECT currency FROM performance_conversion_revisions WHERE workspace_id=${input.context.workspaceId} AND id=${head.revision_id}`;
      if (!conversion || conversion.currency !== item.currency)
        throw new PerformanceError(
          "CONFLICT",
          "Adjustment currency must match the current conversion",
          409,
        );
      const bodyHash = hash({ ...item, amountMinor: amount });
      const [same] =
        await sql`SELECT payload_hash FROM performance_conversion_adjustments WHERE workspace_id=${input.context.workspaceId}
        AND source_id=${input.sourceId} AND source_event_id=${item.sourceEventId} AND revision=${item.revision} FOR UPDATE`;
      if (same) {
        if (same.payload_hash !== bodyHash)
          throw new PerformanceError(
            "CONFLICT",
            "Adjustment revision has conflicting content",
            409,
          );
        outcomes.push({
          sourceEventId: item.sourceEventId,
          status: "replayed",
        });
        continue;
      }
      const [latest] =
        await sql`SELECT revision,conversion_source_event_id FROM performance_conversion_adjustments WHERE workspace_id=${input.context.workspaceId}
        AND source_id=${input.sourceId} AND source_event_id=${item.sourceEventId} ORDER BY revision DESC LIMIT 1`;
      if (
        latest &&
        latest.conversion_source_event_id !== item.conversionSourceEventId
      )
        throw new PerformanceError(
          "CONFLICT",
          "An adjustment event cannot be retargeted to another conversion",
          409,
        );
      if (latest && item.revision <= Number(latest.revision))
        throw new PerformanceError(
          "CONFLICT",
          "Adjustment revision is not newer",
          409,
        );
      await sql`INSERT INTO performance_conversion_adjustments(workspace_id,source_id,source_event_id,conversion_source_event_id,revision,payload_hash,
        conversion_revision_id,amount_minor,currency,reason)
        VALUES(${input.context.workspaceId},${input.sourceId},${item.sourceEventId},${item.conversionSourceEventId},${item.revision},${bodyHash},${head.revision_id},${amount},${item.currency},${item.reason})`;
      outcomes.push({ sourceEventId: item.sourceEventId, status: "current" });
    }
    const result = { accepted: outcomes.length, outcomes };
    await sql`UPDATE performance_request_keys SET status='committed',result=${sql.json(result)},updated_at=now()
      WHERE workspace_id=${input.context.workspaceId} AND actor_id=${input.context.actorId} AND operation=${operation} AND idempotency_key=${input.idempotencyKey}`;
    await appendImportAudit(
      input.context,
      "performance.adjustment.imported",
      input.sourceId,
      outcomes.filter((outcome) => outcome.status === "current").length,
    );
    return result;
  });
}

export async function syncStatus(context: PerformanceActorContext, id: string) {
  const rows = await withPerformanceTx(
    context.transaction,
    (
      sql,
    ) => sql`SELECT id,source_id,status,range_start,range_end,attempt,next_attempt_at,sanitized_error
    FROM performance_sync_runs WHERE workspace_id=${context.workspaceId} AND id=${id}`,
  );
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
  sourceId = sourceId.toLowerCase();
  const payloadHash = hash({
    sourceId,
    from: from.toISOString(),
    to: to.toISOString(),
  });
  return withPerformanceTx(context.transaction, async (sql) => {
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
      await sql`SELECT s.id,s.fetch_generation,s.current_metrics_configuration_revision,c.upstream_binding_revision FROM performance_sources s LEFT JOIN performance_metrics_configurations c ON c.workspace_id=s.workspace_id AND c.source_id=s.id AND c.revision=s.current_metrics_configuration_revision WHERE s.workspace_id=${context.workspaceId} AND s.id=${sourceId} AND s.state='active' FOR UPDATE OF s`;
    if (!source)
      throw new PerformanceError(
        "PROVIDER_UNAVAILABLE",
        "No configured provider source is available",
        503,
      );
    if (
      context.workspaceContext &&
      !(await currentReadSourceIds(context, [sourceId])).includes(sourceId)
    )
      throw new PerformanceError(
        "PROVIDER_UNAVAILABLE",
        "No current verified Metrics configuration is available",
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
        await sql`INSERT INTO performance_sync_runs(workspace_id,source_id,request_key,initiator_user_id,range_start,range_end,fetch_generation,configuration_revision,upstream_binding_revision)
        VALUES(${context.workspaceId},${sourceId},${key},${context.actorId},${from},${to},${generation},${source.current_metrics_configuration_revision},${source.upstream_binding_revision}) RETURNING id,status`;
    }
    const result = { id: run.id, status: run.status };
    await sql`INSERT INTO performance_request_keys(workspace_id,actor_id,operation,idempotency_key,payload_hash,result,status,expires_at)
      VALUES(${context.workspaceId},${context.actorId},'sync.create',${key},${payloadHash},${sql.json(result)},'committed',now()+interval '24 hours')`;
    return result;
  });
}

/** Bounded lease acquisition for a worker invocation; every commit checks this fence. */
export async function claimSyncBatch(
  limit = 10,
  leaseSeconds = 60,
  transaction?: unknown,
  workspaceId?: string,
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50)
    throw new Error("limit must be 1..50");
  if (
    !Number.isInteger(leaseSeconds) ||
    leaseSeconds < 10 ||
    leaseSeconds > 300
  )
    throw new Error("leaseSeconds must be 10..300");
  return withPerformanceTx(
    transaction,
    async (sql) => sql`
    WITH candidates AS (
      SELECT workspace_id,id FROM performance_sync_runs
       WHERE (${workspaceId ?? null}::uuid IS NULL OR workspace_id=${workspaceId ?? null})
         AND (status='queued' OR (status='running' AND lease_until < clock_timestamp()))
       ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT ${limit}
    )
    UPDATE performance_sync_runs r SET status='running',attempt=r.attempt+1,lease_fence=r.lease_fence+1,
      lease_until=clock_timestamp()+(${leaseSeconds} * interval '1 second'),updated_at=now()
    FROM candidates c WHERE r.id=c.id AND r.workspace_id=c.workspace_id
    RETURNING r.id,r.workspace_id,r.source_id,r.initiator_user_id,r.range_start,r.range_end,r.lease_fence,r.fetch_generation,r.cursor,r.attempt
  `,
  );
}

/** Read only the immutable scope; claim repeats this after Identity locks the workspace. */
export async function lookupSyncScope(runId: string, deadline?: number) {
  const [row] = await withPerformanceTx(
    undefined,
    (sql) => workerQueryBudget(
      sql,
      deadline,
    )`SELECT r.workspace_id,r.initiator_user_id
    FROM performance_sync_runs r
    JOIN identity_workspaces w ON w.id=r.workspace_id AND w.owner_user_id::text=r.initiator_user_id
    JOIN identity_memberships m
      ON m.workspace_id=r.workspace_id AND m.user_id::text=r.initiator_user_id
    WHERE r.id=${runId} AND r.status IN ('queued','running')`,
  );
  return row
    ? {
        workspaceId: String(row.workspace_id),
        initiatorUserId: String(row.initiator_user_id),
      }
    : null;
}

export async function listRunnableSyncIds(limit: number, deadline?: number) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 20)
    throw new Error("limit must be 1..20");
  return withPerformanceTx(
    undefined,
    async (sql) => workerQueryBudget(
      sql,
      deadline,
    )`SELECT r.id FROM performance_sync_runs r
    JOIN identity_workspaces w ON w.id=r.workspace_id AND w.owner_user_id::text=r.initiator_user_id
    JOIN identity_memberships m ON m.workspace_id=r.workspace_id AND m.user_id::text=r.initiator_user_id
    WHERE (r.status='queued' AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= clock_timestamp()))
       OR (r.status='running' AND r.lease_until < clock_timestamp())
    ORDER BY r.created_at,r.id LIMIT ${limit}`,
  );
}

export async function claimSyncRun(
  runId: string,
  transaction: unknown,
  leaseSeconds = 60,
  deadline?: number,
) {
  return withPerformanceTx(transaction, async (unbounded) => {
    const sql =
      deadline === undefined
        ? unbounded
        : consentJobQueryBudget(unbounded, deadline);
    await sql`SELECT id FROM performance_sync_runs WHERE id=${runId} FOR UPDATE`;
    const [terminal] =
      await sql`UPDATE performance_sync_runs SET status='failed',
      lease_until=NULL,next_attempt_at=NULL,sanitized_error='retry_limit',updated_at=now()
      WHERE id=${runId} AND attempt >= 5 AND (
        (status='running' AND lease_until < clock_timestamp()) OR status='queued'
      )
      RETURNING id,status`;
    if (terminal) return terminal;
    const [row] =
      await sql`UPDATE performance_sync_runs SET status='running',attempt=attempt+1,
      lease_fence=lease_fence+1,lease_until=clock_timestamp()+(${leaseSeconds} * interval '1 second'),updated_at=now()
      WHERE id=${runId} AND (status='queued' OR (status='running' AND lease_until < clock_timestamp()))
        AND attempt < 5 AND (next_attempt_at IS NULL OR next_attempt_at <= clock_timestamp())
      RETURNING id,workspace_id,source_id,initiator_user_id,range_start,range_end,lease_fence,fetch_generation,cursor,attempt,configuration_revision,upstream_binding_revision`;
    return row ?? null;
  });
}

export async function listRunnableAttributionJobs(
  limit: number,
  deadline?: number,
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 20)
    throw new Error("limit must be 1..20");
  return withPerformanceTx(
    undefined,
    async (sql) => workerQueryBudget(
      sql,
      deadline,
    )`SELECT j.id,j.workspace_id,j.initiator_user_id FROM performance_attribution_jobs j
      JOIN identity_workspaces w ON w.id=j.workspace_id AND w.owner_user_id::text=j.initiator_user_id
      JOIN identity_memberships m ON m.workspace_id=j.workspace_id AND m.user_id::text=j.initiator_user_id
      WHERE (j.state='queued' AND j.attempts < 5 AND j.next_attempt_at <= clock_timestamp())
        OR (j.state='running' AND j.lease_until < clock_timestamp())
      ORDER BY j.next_attempt_at,j.id LIMIT ${limit}`,
  );
}

export async function claimAttributionJob(
  id: string,
  transaction: unknown,
  leaseSeconds = 60,
  deadline?: number,
) {
  return withPerformanceTx(transaction, async (unbounded) => {
    const sql = workerQueryBudget(unbounded, deadline);
    await sql`SELECT id FROM performance_attribution_jobs WHERE id=${id} FOR UPDATE`;
    const [row] =
      await sql`UPDATE performance_attribution_jobs SET state=CASE WHEN attempts >= 4 THEN 'blocked' ELSE 'running' END,
      attempts=attempts+1,fence=fence+1,
      lease_until=CASE WHEN attempts >= 4 THEN NULL ELSE clock_timestamp()+(${leaseSeconds} * interval '1 second') END
      WHERE id=${id} AND ((state='queued' AND next_attempt_at <= clock_timestamp()) OR (state='running' AND lease_until < clock_timestamp()))
      RETURNING id,workspace_id,initiator_user_id,source_id,source_event_id,fence,attempts,state`;
    return row ?? null;
  });
}

export async function failAttributionJob(input: {
  workspaceId: string;
  id: string;
  fence: number;
  attempts: number;
  transaction: unknown;
  deadline?: number;
}) {
  return withPerformanceTx(input.transaction, async (unbounded) => {
    const sql = workerQueryBudget(unbounded, input.deadline);
    await sql`SELECT id FROM performance_attribution_jobs
      WHERE workspace_id=${input.workspaceId} AND id=${input.id} FOR UPDATE`;
    const [row] = await sql`UPDATE performance_attribution_jobs
    SET state=${input.attempts >= 4 ? "blocked" : "queued"},
      next_attempt_at=CASE WHEN ${input.attempts >= 4} THEN next_attempt_at
        ELSE clock_timestamp() + (LEAST(300,15 * power(2,${input.attempts})) * interval '1 second') END,
      lease_until=NULL WHERE workspace_id=${input.workspaceId} AND id=${input.id} AND state='running'
        AND fence=${input.fence} AND lease_until > clock_timestamp() RETURNING state`;
    return row?.state ?? "superseded";
  });
}

async function calculateAttributionForHead(
  sql: PerformanceQuery,
  workspaceId: string,
  sourceId: string,
  sourceEventId: string,
) {
  const [head] =
    await sql`SELECT h.revision_id,r.occurred_at,r.token_hash,r.token_namespace_id
      FROM performance_conversion_heads h JOIN performance_conversion_revisions r ON r.workspace_id=h.workspace_id AND r.id=h.revision_id
      WHERE h.workspace_id=${workspaceId} AND h.source_id=${sourceId} AND h.source_event_id=${sourceEventId} FOR UPDATE OF h`;
  if (!head)
    throw new PerformanceError("NOT_FOUND", "Conversion head not found", 404);
  const [consent] =
    await sql`SELECT enabled,generation FROM performance_attribution_consent WHERE workspace_id=${workspaceId} FOR UPDATE`;
  const enabled = Boolean(consent?.enabled);
  const generation = Number(consent?.generation ?? 0);
  const occurredAt = performanceDate(head.occurred_at);
  const namespaceId = head.token_namespace_id
    ? String(head.token_namespace_id)
    : null;
  const tokenHash = head.token_hash ? String(head.token_hash) : null;
  const tokenRetained =
    Boolean(tokenHash) && occurredAt.getTime() >= Date.now() - 30 * 86400000;
  let historyEpoch = 0;
  const touchpoints: {
    id: string;
    namespace_id: string;
    token_hash: string;
    clicked_at: Date;
  }[] = [];
  const coverage: {
    interval_start: Date;
    interval_end: Date;
    closed_through: Date;
    complete: boolean;
    purged_gap: boolean;
  }[] = [];
  if (enabled && tokenRetained && namespaceId && tokenHash) {
    const [epoch] =
      await sql`SELECT epoch FROM performance_token_history_epochs WHERE workspace_id=${workspaceId}
        AND namespace_id=${namespaceId} AND token_hash=${tokenHash} FOR UPDATE`;
    historyEpoch = Number(epoch?.epoch ?? 0);
    const start = new Date(occurredAt.getTime() - 7 * 86400000);
    touchpoints.push(
      ...((await sql`SELECT id,namespace_id,token_hash,clicked_at FROM performance_touchpoints
        WHERE workspace_id=${workspaceId} AND namespace_id=${namespaceId} AND token_hash=${tokenHash}
          AND consent_generation=${generation} AND clicked_at >= ${start} AND clicked_at <= ${occurredAt} AND expires_at > now()
        ORDER BY clicked_at DESC,id ASC`) as typeof touchpoints),
    );
    coverage.push(
      ...((await sql`SELECT interval_start,interval_end,closed_through,complete,purged_gap FROM performance_history_coverage
        WHERE workspace_id=${workspaceId} AND namespace_id=${namespaceId} AND token_hash=${tokenHash}
          AND interval_start < ${occurredAt} AND interval_end > ${start}`) as typeof coverage),
    );
  }
  const start = new Date(occurredAt.getTime() - 7 * 86400000);
  const windowComplete =
    Boolean(namespaceId && tokenHash) &&
    clickWindowStillRetained(occurredAt, new Date()) &&
    isAttributionHistoryComplete({
      from: start,
      occurredAt,
      segments: coverage.map((row) => ({
        intervalStart: performanceDate(row.interval_start),
        intervalEnd: performanceDate(row.interval_end),
        closedThrough: performanceDate(row.closed_through),
        complete: Boolean(row.complete),
        purgedGap: Boolean(row.purged_gap),
      })),
    });
  const result = attributeLastClick({
    enabled,
    occurredAt,
    namespaceId: namespaceId ?? "",
    tokenHash: enabled && tokenRetained ? tokenHash : null,
    tokenRetained,
    touchpoints: touchpoints.map((row) => ({
      id: String(row.id),
      namespaceId: String(row.namespace_id),
      tokenHash: String(row.token_hash),
      clickedAt: performanceDate(row.clicked_at),
    })),
    window: {
      complete: windowComplete,
      closedThrough: coverage.reduce((latest, row) => {
        const observed = performanceDate(row.closed_through);
        return observed > latest ? observed : latest;
      }, new Date(0)),
      purgedGap: coverage.some((row) => Boolean(row.purged_gap)),
    },
  });
  const [prior] =
    await sql`SELECT calculation_version FROM performance_attribution_heads
      WHERE workspace_id=${workspaceId} AND source_id=${sourceId} AND source_event_id=${sourceEventId} FOR UPDATE`;
  const calculationVersion = Number(prior?.calculation_version ?? 0) + 1;
  const inputHash = hash({
    conversionRevisionId: head.revision_id,
    historyEpoch,
    consentGeneration: generation,
    coverage,
    touchpoints: touchpoints.map((row) => [row.id, row.clicked_at]),
    result,
  });
  const [saved] =
    await sql`INSERT INTO performance_attribution_results(workspace_id,source_id,source_event_id,conversion_revision_id,
      model_version,calculation_version,history_epoch,consent_generation,input_hash,touchpoint_id,state)
      VALUES(${workspaceId},${sourceId},${sourceEventId},${head.revision_id},'last-click-7d-v1',${calculationVersion},${historyEpoch},${generation},${inputHash},${result.touchpointId},${result.state})
      RETURNING id`;
  await sql`INSERT INTO performance_attribution_heads(workspace_id,source_id,source_event_id,result_id,calculation_version)
      VALUES(${workspaceId},${sourceId},${sourceEventId},${saved.id},${calculationVersion})
      ON CONFLICT(workspace_id,source_id,source_event_id) DO UPDATE SET result_id=EXCLUDED.result_id,calculation_version=EXCLUDED.calculation_version,updated_at=now()`;
  return { id: saved.id, state: result.state, calculationVersion };
}

export async function processConsentPrivacyBatch(
  transaction: AppTx,
  capability: ServiceCapability,
  input: ConsentJobLease,
  deadline = Date.now() + 50_000,
) {
  assertServiceCapability(capability, "performance.jobs.run");
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      input.workspaceId,
    ) ||
    !/^(0|[1-9][0-9]*)$/.test(input.generation) ||
    !/^[1-9][0-9]*$/.test(input.fence) ||
    !["erase_linkage", "recompute_attribution"].includes(input.jobKind)
  )
    throw new Error("performance_consent_job_lease_invalid");
  const lease = Object.freeze({ ...input });
  return withPerformanceTx(transaction, async (unbounded) => {
    const sql = consentJobQueryBudget(unbounded, deadline);
    const [workspace] =
      await sql`SELECT id FROM identity_workspaces WHERE id=${lease.workspaceId}::uuid FOR UPDATE`;
    if (!workspace) return { state: "not_claimable" as const };
    const [consent] =
      await sql`SELECT enabled,generation::text FROM performance_attribution_consent WHERE workspace_id=${lease.workspaceId}::uuid FOR UPDATE`;
    await sql`SELECT generation FROM performance_consent_jobs WHERE workspace_id=${lease.workspaceId}::uuid
      AND generation=${lease.generation}::bigint AND job_kind=${lease.jobKind} FOR UPDATE`;
    const [job] =
      await sql`SELECT generation FROM performance_consent_jobs WHERE workspace_id=${lease.workspaceId}::uuid
      AND generation=${lease.generation}::bigint AND job_kind=${lease.jobKind} AND status='running'
      AND fence=${lease.fence}::bigint AND updated_at > clock_timestamp()-interval '60 seconds'`;
    if (!job) return { state: "not_claimable" as const };
    async function finish(state: "done" | "queued" | "blocked") {
      const [finished] =
        await sql`UPDATE performance_consent_jobs SET status=${state},updated_at=clock_timestamp(),
        next_attempt_at=CASE WHEN ${state}='queued' THEN clock_timestamp()+interval '1 second' ELSE next_attempt_at END
        WHERE workspace_id=${lease.workspaceId}::uuid AND generation=${lease.generation}::bigint AND job_kind=${lease.jobKind}
          AND status='running' AND fence=${lease.fence}::bigint AND updated_at > clock_timestamp()-interval '60 seconds' RETURNING status`;
      if (!finished)
        throw new PerformanceError(
          "CONFLICT",
          "Consent privacy lease expired before commit",
          409,
        );
      return { state };
    }
    if (!consent) return finish("blocked");
    const currentGeneration = performanceBigInt(consent.generation);
    if (BigInt(lease.generation) < currentGeneration) return finish("done");
    if (BigInt(lease.generation) !== currentGeneration)
      return finish("blocked");
    if (lease.jobKind === "erase_linkage") {
      if (consent.enabled) return finish("blocked");
      await sql`WITH batch AS (SELECT id FROM performance_conversion_revisions WHERE workspace_id=${lease.workspaceId}
        AND (token_hash IS NOT NULL OR token_namespace_id IS NOT NULL) ORDER BY id LIMIT 500)
        UPDATE performance_conversion_revisions r SET token_hash=NULL,token_namespace_id=NULL FROM batch WHERE r.workspace_id=${lease.workspaceId} AND r.id=batch.id`;
      await sql`WITH batch AS (SELECT id FROM performance_attribution_results WHERE workspace_id=${lease.workspaceId}
        AND (touchpoint_id IS NOT NULL OR state<>'disabled' OR consent_generation<>${lease.generation}::bigint) ORDER BY id LIMIT 500)
        UPDATE performance_attribution_results r SET state='disabled',touchpoint_id=NULL,consent_generation=${lease.generation}::bigint,
        input_hash=${hash({ state: "disabled", generation: Number(lease.generation) })} FROM batch WHERE r.workspace_id=${lease.workspaceId} AND r.id=batch.id`;
      await sql`WITH batch AS (SELECT t.id FROM performance_touchpoints t WHERE t.workspace_id=${lease.workspaceId}
        AND NOT EXISTS(SELECT 1 FROM performance_attribution_results r WHERE r.workspace_id=t.workspace_id AND r.touchpoint_id=t.id)
        ORDER BY t.id LIMIT 500) DELETE FROM performance_touchpoints t USING batch WHERE t.workspace_id=${lease.workspaceId} AND t.id=batch.id`;
      await sql`WITH batch AS (SELECT ctid FROM performance_history_coverage WHERE workspace_id=${lease.workspaceId} LIMIT 500)
        DELETE FROM performance_history_coverage c USING batch WHERE c.workspace_id=${lease.workspaceId} AND c.ctid=batch.ctid`;
      await sql`WITH batch AS (SELECT e.ctid FROM performance_token_history_epochs e WHERE e.workspace_id=${lease.workspaceId}
        AND NOT EXISTS(SELECT 1 FROM performance_history_coverage c WHERE c.workspace_id=e.workspace_id AND c.namespace_id=e.namespace_id AND c.token_hash=e.token_hash) LIMIT 500)
        DELETE FROM performance_token_history_epochs e USING batch WHERE e.workspace_id=${lease.workspaceId} AND e.ctid=batch.ctid`;
      await sql`WITH batch AS (SELECT id FROM performance_attribution_jobs WHERE workspace_id=${lease.workspaceId} ORDER BY id LIMIT 500)
        DELETE FROM performance_attribution_jobs j USING batch WHERE j.workspace_id=${lease.workspaceId} AND j.id=batch.id`;
      const [remaining] =
        await sql`SELECT EXISTS(SELECT 1 FROM performance_conversion_revisions WHERE workspace_id=${lease.workspaceId} AND (token_hash IS NOT NULL OR token_namespace_id IS NOT NULL))
        OR EXISTS(SELECT 1 FROM performance_attribution_results WHERE workspace_id=${lease.workspaceId} AND (touchpoint_id IS NOT NULL OR state<>'disabled' OR consent_generation<>${lease.generation}::bigint))
        OR EXISTS(SELECT 1 FROM performance_touchpoints WHERE workspace_id=${lease.workspaceId})
        OR EXISTS(SELECT 1 FROM performance_history_coverage WHERE workspace_id=${lease.workspaceId})
        OR EXISTS(SELECT 1 FROM performance_token_history_epochs WHERE workspace_id=${lease.workspaceId})
        OR EXISTS(SELECT 1 FROM performance_attribution_jobs WHERE workspace_id=${lease.workspaceId}) AS pending`;
      return finish(remaining.pending ? "queued" : "done");
    }
    const heads =
      await sql`SELECT h.source_id,h.source_event_id FROM performance_conversion_heads h
      LEFT JOIN performance_attribution_heads a ON a.workspace_id=h.workspace_id AND a.source_id=h.source_id AND a.source_event_id=h.source_event_id
      LEFT JOIN performance_attribution_results r ON r.workspace_id=a.workspace_id AND r.id=a.result_id
      WHERE h.workspace_id=${lease.workspaceId} AND (r.id IS NULL OR r.conversion_revision_id<>h.revision_id
        OR r.consent_generation<>${lease.generation}::bigint OR r.model_version<>'last-click-7d-v1'
        OR (${!consent.enabled} AND (r.state<>'disabled' OR r.touchpoint_id IS NOT NULL)))
      ORDER BY h.source_id,h.source_event_id LIMIT 500`;
    for (const head of heads) {
      remainingConsentJobBudget(deadline);
      await calculateAttributionForHead(
        sql,
        lease.workspaceId,
        String(head.source_id),
        String(head.source_event_id),
      );
    }
    return finish(heads.length === 500 ? "queued" : "done");
  });
}

export async function completeAttributionJob(input: {
  workspaceId: string;
  id: string;
  fence: number;
  transaction: unknown;
  deadline?: number;
}) {
  return withPerformanceTx(input.transaction, async (unbounded) => {
    const sql = workerQueryBudget(unbounded, input.deadline);
    await sql`SELECT id FROM performance_attribution_jobs
      WHERE workspace_id=${input.workspaceId} AND id=${input.id} FOR UPDATE`;
    const [job] =
      await sql`SELECT id,source_id,source_event_id,namespace_id,fence FROM performance_attribution_jobs
      WHERE workspace_id=${input.workspaceId} AND id=${input.id} AND state='running' AND fence=${input.fence} AND lease_until > clock_timestamp()`;
    if (!job)
      throw new PerformanceError(
        "CONFLICT",
        "Attribution lease expired or was superseded",
        409,
      );
    const result = await calculateAttributionForHead(
      sql,
      input.workspaceId,
      String(job.source_id),
      String(job.source_event_id),
    );
    const [done] =
      await sql`UPDATE performance_attribution_jobs SET state='done',lease_until=NULL,namespace_id=NULL,token_hash=NULL
      WHERE workspace_id=${input.workspaceId} AND id=${input.id} AND fence=${input.fence} AND state='running' AND lease_until > clock_timestamp() RETURNING id`;
    if (!done)
      throw new PerformanceError(
        "CONFLICT",
        "Attribution lease expired before commit",
        409,
      );
    return result;
  });
}

export async function listRetentionWorkspaceScopes(
  limit: number,
  deadline?: number,
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 20)
    throw new Error("limit must be 1..20");
  return withPerformanceTx(
    undefined,
    async (sql) => workerQueryBudget(
      sql,
      deadline,
    )`SELECT w.id AS workspace_id,w.owner_user_id AS initiator_user_id
      FROM identity_workspaces w
      JOIN identity_memberships m ON m.workspace_id=w.id AND m.user_id=w.owner_user_id
      WHERE NOT EXISTS (SELECT 1 FROM performance_retention_jobs j WHERE j.workspace_id=w.id
        AND j.run_date=current_date AND j.status='done')
        AND NOT EXISTS (SELECT 1 FROM performance_retention_jobs j WHERE j.workspace_id=w.id
          AND j.run_date=current_date AND ((j.status='queued' AND j.next_attempt_at > now())
            OR (j.status='running' AND j.lease_until >= now())))
      ORDER BY w.id LIMIT ${limit}`,
  );
}

/** Daily retention batch, bounded by 500 clicks and 500 linkage tokens per tenant transaction. */
export async function runRetentionSweep(input: {
  workspaceId: string;
  initiatorUserId: string;
  transaction: unknown;
  deadline?: number;
}) {
  return withPerformanceTx(input.transaction, async (unbounded) => {
    const sql = workerQueryBudget(unbounded, input.deadline);
    await sql`INSERT INTO performance_retention_jobs(workspace_id,initiator_user_id,run_date)
      VALUES(${input.workspaceId},${input.initiatorUserId},current_date) ON CONFLICT(workspace_id,run_date) DO NOTHING`;
    const [lockedJob] = await sql`SELECT id FROM performance_retention_jobs
      WHERE workspace_id=${input.workspaceId} AND run_date=current_date FOR UPDATE`;
    if (!lockedJob)
      return { state: "not_claimable", expiredClicks: 0, expiredTokens: 0 };
    const [job] =
      await sql`UPDATE performance_retention_jobs SET initiator_user_id=${input.initiatorUserId},
      status='running',attempts=attempts+1,fence=fence+1,lease_until=clock_timestamp()+interval '60 seconds',updated_at=now()
      WHERE workspace_id=${input.workspaceId} AND run_date=current_date AND status IN ('queued','running')
        AND (status='queued' OR lease_until < clock_timestamp()) AND next_attempt_at <= clock_timestamp()
      RETURNING id,fence`;
    if (!job)
      return { state: "not_claimable", expiredClicks: 0, expiredTokens: 0 };
    const expiredClicks =
      await sql`SELECT id,namespace_id,token_hash,clicked_at FROM performance_touchpoints
      WHERE workspace_id=${input.workspaceId} AND expires_at <= now() ORDER BY expires_at,id
      FOR UPDATE SKIP LOCKED LIMIT 500`;
    for (const click of expiredClicks) {
      await sql`INSERT INTO performance_token_history_epochs(workspace_id,namespace_id,token_hash)
        VALUES(${input.workspaceId},${click.namespace_id},${click.token_hash})
        ON CONFLICT(workspace_id,namespace_id,token_hash) DO UPDATE SET epoch=performance_token_history_epochs.epoch+1,updated_at=now()`;
      await sql`UPDATE performance_history_coverage SET complete=false,purged_gap=true,verified_at=now()
        WHERE workspace_id=${input.workspaceId} AND namespace_id=${click.namespace_id} AND token_hash=${click.token_hash}
          AND interval_start <= ${click.clicked_at} AND interval_end >= ${click.clicked_at}`;
      await enqueueAffectedAttributions(
        sql,
        input.workspaceId,
        input.initiatorUserId,
        String(click.namespace_id),
        String(click.token_hash),
        performanceDate(click.clicked_at),
      );
      const results =
        await sql`SELECT id,source_id,source_event_id,calculation_version FROM performance_attribution_results
        WHERE workspace_id=${input.workspaceId} AND touchpoint_id=${click.id}`;
      for (const result of results) {
        const inputHash = hash({
          state: "unknown_history",
          purgedTouchpointId: click.id,
        });
        await sql`UPDATE performance_attribution_results SET touchpoint_id=NULL,state='unknown_history',input_hash=${inputHash}
          WHERE workspace_id=${input.workspaceId} AND id=${result.id}`;
      }
    }
    const expiredClickIds = expiredClicks.map((row) => row.id);
    if (expiredClickIds.length)
      await sql`DELETE FROM performance_touchpoints WHERE workspace_id=${input.workspaceId} AND id=ANY(${sql.array(expiredClickIds)}::uuid[])`;

    const expiredTokens =
      await sql`SELECT id,source_id,source_event_id,token_namespace_id,token_hash FROM performance_conversion_revisions
      WHERE workspace_id=${input.workspaceId} AND occurred_at < now()-interval '30 days'
        AND token_hash IS NOT NULL ORDER BY occurred_at,id FOR UPDATE SKIP LOCKED LIMIT 500`;
    for (const conversion of expiredTokens) {
      const namespaceId = String(conversion.token_namespace_id);
      const tokenHash = String(conversion.token_hash);
      await sql`INSERT INTO performance_token_history_epochs(workspace_id,namespace_id,token_hash)
        VALUES(${input.workspaceId},${namespaceId},${tokenHash})
        ON CONFLICT(workspace_id,namespace_id,token_hash) DO UPDATE SET epoch=performance_token_history_epochs.epoch+1,updated_at=now()`;
      await sql`UPDATE performance_conversion_revisions SET token_hash=NULL,token_namespace_id=NULL
        WHERE workspace_id=${input.workspaceId} AND id=${conversion.id}`;
      const erasedHash = hash({
        state: "unknown_history",
        expiredConversionRevisionId: conversion.id,
      });
      await sql`UPDATE performance_attribution_results SET touchpoint_id=NULL,state='unknown_history',input_hash=${erasedHash}
        WHERE workspace_id=${input.workspaceId} AND source_id=${conversion.source_id}
          AND source_event_id=${conversion.source_event_id} AND conversion_revision_id=${conversion.id}`;
      await sql`INSERT INTO performance_attribution_jobs(workspace_id,initiator_user_id,namespace_id,token_hash,source_id,source_event_id)
        VALUES(${input.workspaceId},${input.initiatorUserId},NULL,NULL,${conversion.source_id},${conversion.source_event_id})
        ON CONFLICT(workspace_id,source_id,source_event_id) DO UPDATE SET initiator_user_id=EXCLUDED.initiator_user_id,
          namespace_id=NULL,token_hash=NULL,state='queued',next_attempt_at=now()`;
    }
    await sql`UPDATE performance_attribution_jobs j SET namespace_id=NULL,token_hash=NULL
      WHERE j.workspace_id=${input.workspaceId} AND j.token_hash IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM performance_conversion_heads h
          JOIN performance_conversion_revisions r ON r.workspace_id=h.workspace_id AND r.id=h.revision_id
          WHERE h.workspace_id=j.workspace_id AND h.source_id=j.source_id AND h.source_event_id=j.source_event_id
            AND r.occurred_at >= now()-interval '30 days' AND r.token_namespace_id=j.namespace_id AND r.token_hash=j.token_hash
        )`;
    const expiredNonces = await sql`WITH stale AS (
        SELECT ctid FROM performance_source_import_nonces
        WHERE workspace_id=${input.workspaceId} AND created_at < now()-interval '30 days'
        ORDER BY created_at,source_id,nonce LIMIT 500
      ) DELETE FROM performance_source_import_nonces n USING stale
        WHERE n.ctid=stale.ctid RETURNING n.nonce`;
    const staleEpochs =
      await sql`SELECT e.namespace_id,e.token_hash FROM performance_token_history_epochs e
      WHERE e.workspace_id=${input.workspaceId}
        AND NOT EXISTS (SELECT 1 FROM performance_conversion_heads h
          JOIN performance_conversion_revisions r ON r.workspace_id=h.workspace_id AND r.id=h.revision_id
          WHERE h.workspace_id=e.workspace_id AND r.token_namespace_id=e.namespace_id AND r.token_hash=e.token_hash
            AND r.occurred_at >= now()-interval '30 days')
        AND NOT EXISTS (SELECT 1 FROM performance_touchpoints t
          WHERE t.workspace_id=e.workspace_id AND t.namespace_id=e.namespace_id AND t.token_hash=e.token_hash)
      ORDER BY e.updated_at,e.namespace_id,e.token_hash FOR UPDATE SKIP LOCKED LIMIT 500`;
    if (staleEpochs.length) {
      const namespaces = staleEpochs.map((row) => String(row.namespace_id));
      const hashes = staleEpochs.map((row) => String(row.token_hash));
      await sql`DELETE FROM performance_history_coverage c WHERE c.workspace_id=${input.workspaceId}
        AND (c.namespace_id,c.token_hash) IN (
          SELECT * FROM UNNEST(${sql.array(namespaces)}::uuid[],${sql.array(hashes)}::char(64)[])
        )`;
      await sql`DELETE FROM performance_token_history_epochs e WHERE e.workspace_id=${input.workspaceId}
        AND (e.namespace_id,e.token_hash) IN (
          SELECT * FROM UNNEST(${sql.array(namespaces)}::uuid[],${sql.array(hashes)}::char(64)[])
        )`;
    }
    const expiredDecisions = await sql`SELECT id FROM performance_decisions
      WHERE workspace_id=${input.workspaceId} AND created_at < now()-interval '374 days'
      ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 500`;
    if (expiredDecisions.length) {
      const ids = sql.array(expiredDecisions.map((row) => String(row.id)));
      await sql`DELETE FROM performance_handoff_outbox WHERE workspace_id=${input.workspaceId}
        AND decision_id=ANY(${ids}::uuid[])`;
      await sql`DELETE FROM performance_decisions WHERE workspace_id=${input.workspaceId}
        AND id=ANY(${ids}::uuid[])`;
    }
    const expiredLearnings = await sql`WITH stale AS (
        SELECT id FROM performance_learnings WHERE workspace_id=${input.workspaceId}
          AND created_at < now()-interval '374 days'
          AND NOT EXISTS (SELECT 1 FROM performance_decisions d
            WHERE d.workspace_id=performance_learnings.workspace_id
              AND d.learning_id=performance_learnings.id)
        ORDER BY created_at,id LIMIT 500
      ) DELETE FROM performance_learnings l USING stale WHERE l.workspace_id=${input.workspaceId}
        AND l.id=stale.id RETURNING l.id`;

    const expiredConversions =
      await sql`SELECT h.source_id,h.source_event_id FROM performance_conversion_heads h
      JOIN performance_conversion_revisions r ON r.workspace_id=h.workspace_id AND r.id=h.revision_id
      WHERE h.workspace_id=${input.workspaceId} AND r.occurred_at < now()-interval '374 days'
      ORDER BY r.occurred_at,h.source_id,h.source_event_id FOR UPDATE OF h SKIP LOCKED LIMIT 500`;
    if (expiredConversions.length) {
      const sourceIds = expiredConversions.map((row) => String(row.source_id));
      const eventIds = expiredConversions.map((row) =>
        String(row.source_event_id),
      );
      await sql`DELETE FROM performance_attribution_heads h WHERE h.workspace_id=${input.workspaceId}
        AND (h.source_id,h.source_event_id) IN (
          SELECT * FROM UNNEST(${sql.array(sourceIds)}::uuid[],${sql.array(eventIds)}::varchar[])
        )`;
      await sql`DELETE FROM performance_attribution_results r WHERE r.workspace_id=${input.workspaceId}
        AND (r.source_id,r.source_event_id) IN (
          SELECT * FROM UNNEST(${sql.array(sourceIds)}::uuid[],${sql.array(eventIds)}::varchar[])
        )`;
      await sql`DELETE FROM performance_attribution_jobs j WHERE j.workspace_id=${input.workspaceId}
        AND (j.source_id,j.source_event_id) IN (
          SELECT * FROM UNNEST(${sql.array(sourceIds)}::uuid[],${sql.array(eventIds)}::varchar[])
        )`;
      await sql`DELETE FROM performance_conversion_adjustments a WHERE a.workspace_id=${input.workspaceId}
        AND (a.source_id,a.conversion_source_event_id) IN (
          SELECT * FROM UNNEST(${sql.array(sourceIds)}::uuid[],${sql.array(eventIds)}::varchar[])
        )`;
      await sql`DELETE FROM performance_conversion_heads h WHERE h.workspace_id=${input.workspaceId}
        AND (h.source_id,h.source_event_id) IN (
          SELECT * FROM UNNEST(${sql.array(sourceIds)}::uuid[],${sql.array(eventIds)}::varchar[])
        )`;
      await sql`DELETE FROM performance_conversion_revisions r WHERE r.workspace_id=${input.workspaceId}
        AND (r.source_id,r.source_event_id) IN (
          SELECT * FROM UNNEST(${sql.array(sourceIds)}::uuid[],${sql.array(eventIds)}::varchar[])
        )`;
    }
    const expiredAttributionResults = await sql`WITH stale AS (
        SELECT r.id FROM performance_attribution_results r
        WHERE r.workspace_id=${input.workspaceId} AND r.created_at < now()-interval '374 days'
          AND NOT EXISTS (SELECT 1 FROM performance_attribution_heads h
            WHERE h.workspace_id=r.workspace_id AND h.result_id=r.id)
        ORDER BY r.created_at,r.id LIMIT 500
      ) DELETE FROM performance_attribution_results r USING stale
        WHERE r.workspace_id=${input.workspaceId} AND r.id=stale.id RETURNING r.id`;
    const expiredMetricRevisions =
      await sql`SELECT r.id FROM performance_metric_revisions r
      WHERE r.workspace_id=${input.workspaceId} AND r.interval_end < now()-interval '374 days'
        AND NOT EXISTS (SELECT 1 FROM performance_learnings l
          WHERE l.workspace_id=r.workspace_id AND r.id=ANY(l.evidence_revision_ids))
      ORDER BY r.interval_end,r.id FOR UPDATE SKIP LOCKED LIMIT 500`;
    if (expiredMetricRevisions.length) {
      const ids = sql.array(
        expiredMetricRevisions.map((row) => String(row.id)),
      );
      await sql`DELETE FROM performance_metric_heads WHERE workspace_id=${input.workspaceId}
        AND revision_id=ANY(${ids}::uuid[])`;
      await sql`DELETE FROM performance_metric_revisions WHERE workspace_id=${input.workspaceId}
        AND id=ANY(${ids}::uuid[])`;
    }
    const expiredCoverage = await sql`WITH stale AS (
        SELECT ctid FROM performance_coverage_segments c
        WHERE c.workspace_id=${input.workspaceId} AND c.interval_end < now()-interval '374 days'
          AND NOT EXISTS (SELECT 1 FROM performance_metric_revisions r
            JOIN performance_learnings l ON l.workspace_id=r.workspace_id AND r.id=ANY(l.evidence_revision_ids)
            WHERE r.workspace_id=c.workspace_id AND r.source_id=c.source_id AND r.metric=c.metric
              AND r.definition_version=c.definition_version AND r.interval_start < c.interval_end
              AND r.interval_end > c.interval_start)
        ORDER BY c.interval_end,c.ctid LIMIT 500
      ) DELETE FROM performance_coverage_segments c USING stale WHERE c.ctid=stale.ctid RETURNING c.id`;
    const expiredSyncRuns = await sql`WITH stale AS (
        SELECT ctid FROM performance_sync_runs WHERE workspace_id=${input.workspaceId}
          AND created_at < now()-interval '374 days' AND status NOT IN ('queued','running')
          AND NOT EXISTS(SELECT 1 FROM performance_metric_revisions m WHERE m.workspace_id=performance_sync_runs.workspace_id AND m.sync_run_id=performance_sync_runs.id)
          AND NOT EXISTS(SELECT 1 FROM performance_coverage_segments c WHERE c.workspace_id=performance_sync_runs.workspace_id AND c.sync_run_id=performance_sync_runs.id)
        ORDER BY created_at,ctid LIMIT 500
      ) DELETE FROM performance_sync_runs r USING stale WHERE r.ctid=stale.ctid RETURNING r.id`;
    const expiredConfigurationReceipts =
      await sql`WITH stale AS (SELECT ctid FROM performance_metrics_configuration_receipts WHERE workspace_id=${input.workspaceId} AND expires_at <= now() ORDER BY expires_at,ctid LIMIT 500) DELETE FROM performance_metrics_configuration_receipts r USING stale WHERE r.ctid=stale.ctid RETURNING r.request_key`;
    const expiredRequestKeys = await sql`WITH stale AS (
        SELECT ctid FROM performance_request_keys WHERE workspace_id=${input.workspaceId} AND expires_at <= now()
        ORDER BY expires_at,ctid LIMIT 500
      ) DELETE FROM performance_request_keys k USING stale WHERE k.ctid=stale.ctid RETURNING k.idempotency_key`;
    const expiredConsentJobs = await sql`WITH stale AS (
        SELECT ctid FROM performance_consent_jobs WHERE workspace_id=${input.workspaceId}
          AND updated_at < now()-interval '374 days' AND status IN ('done','blocked')
        ORDER BY updated_at,ctid LIMIT 500
      ) DELETE FROM performance_consent_jobs j USING stale WHERE j.ctid=stale.ctid RETURNING j.job_kind`;
    const expiredRetentionJobs = await sql`WITH stale AS (
        SELECT ctid FROM performance_retention_jobs WHERE workspace_id=${input.workspaceId}
          AND updated_at < now()-interval '374 days' AND status IN ('done','blocked')
        ORDER BY updated_at,ctid LIMIT 500
      ) DELETE FROM performance_retention_jobs j USING stale WHERE j.ctid=stale.ctid RETURNING j.id`;
    const remaining =
      expiredClicks.length === 500 ||
      expiredTokens.length === 500 ||
      expiredNonces.length === 500 ||
      staleEpochs.length === 500 ||
      expiredDecisions.length === 500 ||
      expiredLearnings.length === 500 ||
      expiredConversions.length === 500 ||
      expiredAttributionResults.length === 500 ||
      expiredMetricRevisions.length === 500 ||
      expiredCoverage.length === 500 ||
      expiredSyncRuns.length === 500 ||
      expiredRequestKeys.length === 500 ||
      expiredConfigurationReceipts.length === 500 ||
      expiredConsentJobs.length === 500 ||
      expiredRetentionJobs.length === 500;
    const [done] =
      await sql`UPDATE performance_retention_jobs SET status=${remaining ? "queued" : "done"},
      next_attempt_at=CASE WHEN ${remaining} THEN clock_timestamp()+interval '1 second' ELSE next_attempt_at END,
      lease_until=NULL,updated_at=now() WHERE workspace_id=${input.workspaceId} AND id=${job.id}
        AND fence=${job.fence} AND status='running' AND lease_until > clock_timestamp() RETURNING id`;
    if (!done)
      throw new PerformanceError(
        "CONFLICT",
        "Retention lease expired before commit",
        409,
      );
    return {
      state: remaining ? "queued" : "done",
      expiredClicks: expiredClicks.length,
      expiredTokens: expiredTokens.length,
      expiredNonces: expiredNonces.length,
      expiredTokenEpochs: staleEpochs.length,
      erasedOldFacts: {
        decisions: expiredDecisions.length,
        learnings: expiredLearnings.length,
        conversions: expiredConversions.length,
        attributionResults: expiredAttributionResults.length,
        metricRevisions: expiredMetricRevisions.length,
        coverage: expiredCoverage.length,
        syncRuns: expiredSyncRuns.length,
        requestKeys: expiredRequestKeys.length,
        consentJobs: expiredConsentJobs.length,
        retentionJobs: expiredRetentionJobs.length,
      },
    };
  });
}

/** Identity invokes this inside its workspace-erasure transaction before deleting the workspace. */
export async function erasePerformanceWorkspace(
  transaction: AppTx,
  workspaceId: string,
) {
  return withPerformanceTx(transaction, async (sql) => {
    await sql`DELETE FROM performance_request_keys WHERE workspace_id=${workspaceId}`;
    await sql`DELETE FROM performance_handoff_outbox WHERE workspace_id=${workspaceId}`;
    await sql`DELETE FROM performance_decisions WHERE workspace_id=${workspaceId}`;
    await sql`DELETE FROM performance_learnings WHERE workspace_id=${workspaceId}`;
    await sql`DELETE FROM performance_attribution_heads WHERE workspace_id=${workspaceId}`;
    await sql`DELETE FROM performance_attribution_results WHERE workspace_id=${workspaceId}`;
    await sql`DELETE FROM performance_attribution_jobs WHERE workspace_id=${workspaceId}`;
    await sql`DELETE FROM performance_history_coverage WHERE workspace_id=${workspaceId}`;
    await sql`DELETE FROM performance_touchpoints WHERE workspace_id=${workspaceId}`;
    await sql`DELETE FROM performance_token_history_epochs WHERE workspace_id=${workspaceId}`;
    await sql`DELETE FROM performance_conversion_adjustments WHERE workspace_id=${workspaceId}`;
    await sql`DELETE FROM performance_conversion_heads WHERE workspace_id=${workspaceId}`;
    await sql`DELETE FROM performance_conversion_revisions WHERE workspace_id=${workspaceId}`;
    await sql`DELETE FROM performance_consent_jobs WHERE workspace_id=${workspaceId}`;
    await sql`DELETE FROM performance_retention_jobs WHERE workspace_id=${workspaceId}`;
    await sql`DELETE FROM performance_attribution_consent WHERE workspace_id=${workspaceId}`;
    await sql`DELETE FROM performance_sources WHERE workspace_id=${workspaceId}`;
  });
}

export async function finishSync(input: {
  workspaceId: string;
  runId: string;
  fence: number;
  status: "succeeded" | "partial" | "failed";
  sanitizedError?: string;
  transaction?: unknown;
  deadline?: number;
}) {
  const rows = await withPerformanceTx(input.transaction, async (unbounded) => {
    const sql =
      input.deadline === undefined
        ? unbounded
        : consentJobQueryBudget(unbounded, input.deadline);
    await sql`SELECT id FROM performance_sync_runs
        WHERE workspace_id=${input.workspaceId} AND id=${input.runId}
          AND status='running' AND lease_fence=${input.fence}
        FOR UPDATE`;
    return sql`UPDATE performance_sync_runs SET
      status=CASE WHEN ${input.status}='failed' AND attempt < 5 THEN 'queued' ELSE ${input.status} END,
      next_attempt_at=CASE WHEN ${input.status}='failed' AND attempt < 5
        THEN clock_timestamp() + (LEAST(300,15 * power(2,attempt)) * interval '1 second') ELSE NULL END,
      sanitized_error=${input.sanitizedError ?? null},lease_until=NULL,updated_at=now()
      WHERE workspace_id=${input.workspaceId} AND id=${input.runId} AND status='running' AND lease_fence=${input.fence} AND lease_until > clock_timestamp()
      RETURNING id,status`;
  });
  if (!rows.length)
    throw new PerformanceError(
      "CONFLICT",
      "Sync lease is expired or superseded",
      409,
    );
  return rows[0];
}

export async function persistProviderPage(input: {
  workspaceId: string;
  runId: string;
  sourceId: string;
  fence: number;
  page: ProviderPage;
  transaction?: unknown;
  deadline?: number;
}) {
  return withPerformanceTx(input.transaction, async (unbounded) => {
    const sql =
      input.deadline === undefined
        ? unbounded
        : consentJobQueryBudget(unbounded, input.deadline);
    const run =
      await sql`SELECT range_start,range_end,cursor,lease_fence,fetch_generation,configuration_revision FROM performance_sync_runs
      WHERE workspace_id=${input.workspaceId} AND id=${input.runId} AND source_id=${input.sourceId} AND status='running' AND lease_until > clock_timestamp() FOR UPDATE`;
    if (!run.length || Number(run[0].lease_fence) !== input.fence)
      throw new PerformanceError(
        "CONFLICT",
        "Sync lease is expired or superseded",
        409,
      );
    const [source] =
      await sql`SELECT id,state,fetch_generation,capabilities,current_metrics_configuration_revision FROM performance_sources WHERE workspace_id=${input.workspaceId} AND id=${input.sourceId} FOR UPDATE`;
    if (!source)
      throw new PerformanceError("NOT_FOUND", "Source not found", 404);
    if (source.state !== "active")
      throw new PerformanceError(
        "PROVIDER_UNAVAILABLE",
        "Provider source is not active",
        503,
      );
    if (Number(source.fetch_generation) !== Number(run[0].fetch_generation))
      throw new PerformanceError(
        "CONFLICT",
        "A newer provider fetch superseded this result",
        409,
      );
    if (
      run[0].configuration_revision !== null &&
      Number(run[0].configuration_revision) !==
        Number(source.current_metrics_configuration_revision)
    )
      throw new PerformanceError(
        "CONFLICT",
        "Source configuration changed before page commit",
        409,
      );
    const configurationRevision = run[0].configuration_revision ?? null;
    const syncRunId = configurationRevision === null ? null : input.runId;
    const [liveLease] = await sql`SELECT id FROM performance_sync_runs
      WHERE workspace_id=${input.workspaceId} AND id=${input.runId} AND source_id=${input.sourceId}
        AND status='running' AND lease_fence=${input.fence} AND fetch_generation=${run[0].fetch_generation}
        AND lease_until > clock_timestamp()`;
    if (!liveLease)
      throw new PerformanceError(
        "CONFLICT",
        "Sync lease is expired or superseded",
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
        (workspace_id,source_id,logical_key,revision_key,revision_order,payload_hash,metric,definition_version,interval_start,interval_end,observation_kind,counter_epoch,value,amount_minor,currency,dimensions,provider_as_of,configuration_revision,sync_run_id)
        VALUES(${input.workspaceId},${input.sourceId},${observation.logicalKey},${observation.revisionKey},${observation.revisionOrder},${observation.payloadHash},${observation.metric},${observation.definitionVersion},${new Date(observation.intervalStart)},${new Date(observation.intervalEnd)},${observation.kind},${observation.counterEpoch ?? null},${observation.value},${observation.amountMinor},${observation.currency},${sql.json(observation.dimensions)},${new Date(observation.providerAsOf)},${configurationRevision},${syncRunId}) RETURNING id`;
      const [head] =
        await sql`SELECT h.revision_order,r.payload_hash FROM performance_metric_heads h
          JOIN performance_metric_revisions r ON r.workspace_id=h.workspace_id AND r.id=h.revision_id
          WHERE h.workspace_id=${input.workspaceId} AND h.source_id=${input.sourceId} AND h.logical_key=${observation.logicalKey} FOR UPDATE OF h`;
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
        const semanticCorrection =
          head.payload_hash !== observation.payloadHash;
        correction ||= semanticCorrection;
        await sql`UPDATE performance_metric_heads SET revision_id=${revision.id},revision_order=${observation.revisionOrder},updated_at=now()
          WHERE workspace_id=${input.workspaceId} AND source_id=${input.sourceId} AND logical_key=${observation.logicalKey}`;
        if (semanticCorrection) {
          await sql`DELETE FROM performance_coverage_segments WHERE workspace_id=${input.workspaceId} AND source_id=${input.sourceId}
            AND metric=${observation.metric} AND definition_version=${observation.definitionVersion}
            AND dimensions_hash=${hash(observation.dimensions)} AND interval_start < ${new Date(observation.intervalEnd)} AND interval_end > ${new Date(observation.intervalStart)}`;
          await sql`UPDATE performance_learnings SET status='stale',updated_at=now(),evidence_epoch=evidence_epoch+1
            WHERE workspace_id=${input.workspaceId} AND evidence_revision_ids && ARRAY(SELECT id FROM performance_metric_revisions
              WHERE workspace_id=${input.workspaceId} AND source_id=${input.sourceId} AND logical_key=${observation.logicalKey})`;
        }
      }
    }
    for (const segment of input.page.coverage) {
      if (
        Date.parse(segment.start) >= Date.parse(segment.end) ||
        Date.parse(segment.end) <=
          performanceDate(run[0].range_start).getTime() ||
        Date.parse(segment.start) >= performanceDate(run[0].range_end).getTime()
      ) {
        throw new PerformanceError(
          "VALIDATION",
          "Provider coverage exceeded the requested range",
          400,
        );
      }
      const dimensionsHash = hash(segment.dimensions);
      await sql`INSERT INTO performance_sync_coverage_staging
        (workspace_id,run_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end,complete,baseline_available,configuration_revision)
        VALUES(${input.workspaceId},${input.runId},${input.sourceId},${segment.metric},${segment.definitionVersion},${dimensionsHash},${new Date(segment.start)},${new Date(segment.end)},${segment.complete},${segment.baselineAvailable},${configurationRevision})
        ON CONFLICT(workspace_id,run_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end)
        DO UPDATE SET complete=performance_sync_coverage_staging.complete AND EXCLUDED.complete,baseline_available=performance_sync_coverage_staging.baseline_available AND EXCLUDED.baseline_available`;
    }
    if (input.page.cursor) {
      const renewed =
        await sql`UPDATE performance_sync_runs SET cursor=${sql.json(input.page.cursor)},lease_until=clock_timestamp()+interval '60 seconds',updated_at=now()
        WHERE workspace_id=${input.workspaceId} AND id=${input.runId} AND lease_fence=${input.fence} AND status='running' AND lease_until > clock_timestamp() RETURNING id`;
      if (!renewed.length)
        throw new PerformanceError(
          "CONFLICT",
          "Sync lease expired before page commit",
          409,
        );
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
    const metricComplete =
      supportedMetrics.length > 0 &&
      supportedMetrics.every((metric) => {
        const metricSegments = staged.filter(
          (row) => row.metric === metric && row.dimensions_hash === hash({}),
        );
        return (
          assessCoverage({
            from: performanceDate(run[0].range_start),
            to: performanceDate(run[0].range_end),
            sources: [input.sourceId],
            segments: metricSegments as never,
            metric,
          }).state === "complete"
        );
      });
    const fullRange = metricComplete;
    for (const segment of staged) {
      if (fullRange && metricComplete && segment.complete) {
        await sql`DELETE FROM performance_coverage_segments WHERE workspace_id=${input.workspaceId}
          AND source_id=${input.sourceId} AND metric=${segment.metric}
          AND definition_version=${segment.definition_version} AND dimensions_hash=${segment.dimensions_hash}
          AND interval_start < ${segment.interval_end} AND interval_end > ${segment.interval_start}`;
      }
      await sql`INSERT INTO performance_coverage_segments
      (workspace_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end,revision_epoch,verified_at,complete,baseline_available,configuration_revision,sync_run_id)
      VALUES(${input.workspaceId},${input.sourceId},${segment.metric},${segment.definition_version},${segment.dimensions_hash},${segment.interval_start},${segment.interval_end},
        ${Number(run[0].fetch_generation)},${segment.verified_at},${segment.complete},${segment.baseline_available},${configurationRevision},${syncRunId})`;
    }
    await sql`DELETE FROM performance_sync_coverage_staging WHERE workspace_id=${input.workspaceId} AND run_id=${input.runId}`;
    const nextStatus = fullRange && metricComplete ? "succeeded" : "partial";
    const completed =
      await sql`UPDATE performance_sync_runs SET cursor=NULL,status=${nextStatus},lease_until=NULL,updated_at=now()
      WHERE workspace_id=${input.workspaceId} AND id=${input.runId} AND lease_fence=${input.fence} AND status='running' AND lease_until > clock_timestamp() RETURNING id`;
    if (!completed.length)
      throw new PerformanceError(
        "CONFLICT",
        "Sync lease expired before final commit",
        409,
      );
    return {
      status: nextStatus,
      nextCursor: input.page.cursor,
      corrected: correction,
    };
  });
}

/** Completed erasure jobs may expire under retention. Absence means no
 * outstanding erasure proof, rather than a claim about historical completion. */
async function consentPurgeStatus(
  sql: PerformanceQuery,
  workspace: string,
  generation: string,
): Promise<PerformanceConsentPurgeStatus> {
  const [row] = await sql`SELECT CASE
    WHEN bool_or(status='blocked') THEN 'blocked'
    WHEN bool_or(status<>'done') THEN 'pending'
    WHEN count(*)>0 THEN 'complete'
    ELSE 'none' END AS purge_status
    FROM performance_consent_jobs WHERE workspace_id=${workspace}
      AND generation<=${generation}::bigint AND job_kind='erase_linkage'`;
  return row.purge_status as PerformanceConsentPurgeStatus;
}

export async function getConsent(
  context: PerformanceActorContext,
): Promise<PerformanceConsentState> {
  return withPerformanceTx(context.transaction, async (sql) => {
    const [row] = await sql`SELECT enabled,generation,changed_at
      FROM performance_attribution_consent WHERE workspace_id=${context.workspaceId}`;
    const generation = row ? String(row.generation) : "0";
    return {
      enabled: row ? Boolean(row.enabled) : false,
      generation,
      changedAt: row?.changed_at
        ? performanceDate(row.changed_at).toISOString()
        : null,
      purgeStatus: await consentPurgeStatus(
        sql,
        context.workspaceId,
        generation,
      ),
    };
  });
}

export async function updateConsent(
  context: PerformanceActorContext,
  enabled: boolean,
): Promise<PerformanceConsentState & { changed: boolean }> {
  return withPerformanceTx(context.transaction, async (sql) => {
    // The owning HTTP/service context already holds the workspace lock. Match
    // the privacy worker's workspace -> consent -> job order before deciding
    // whether an erase obligation permits a new consent generation.
    // Preserve atomic initialization for supported standalone transactions,
    // without writing an already-existing consent row on a no-op request.
    await sql`INSERT INTO performance_attribution_consent(workspace_id,enabled,generation,changed_by)
      VALUES(${context.workspaceId},false,0,${context.actorId}) ON CONFLICT(workspace_id) DO NOTHING`;
    const [consent] = await sql`SELECT enabled,generation,changed_at
      FROM performance_attribution_consent WHERE workspace_id=${context.workspaceId} FOR UPDATE`;
    const priorGeneration = String(consent.generation);
    const purgeStatus = await consentPurgeStatus(
      sql,
      context.workspaceId,
      priorGeneration,
    );
    if (
      enabled &&
      !consent.enabled &&
      (purgeStatus === "pending" || purgeStatus === "blocked")
    )
      throw new PerformanceError(
        "CONFLICT",
        "Attribution cannot be enabled until prior linkage erasure completes.",
        409,
      );
    if (Boolean(consent.enabled) === enabled)
      return {
        enabled: Boolean(consent.enabled),
        generation: String(consent.generation),
        changedAt: consent.changed_at
          ? performanceDate(consent.changed_at).toISOString()
          : null,
        purgeStatus,
        changed: false,
      };
    const generation = Number(consent.generation) + 1;
    const [updated] =
      await sql`UPDATE performance_attribution_consent SET enabled=${enabled},generation=${generation},changed_by=${context.actorId},changed_at=now(),updated_at=now()
      WHERE workspace_id=${context.workspaceId} RETURNING enabled,generation,changed_at`;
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
    if (context.transaction) {
      await appendAudit(context.transaction as AppTx, {
        workspaceId: workspaceId(context.workspaceId),
        actorUserId: userId(context.actorId),
        actorKind: "user",
        action: "performance.attribution.consent_changed",
        targetType: "attribution_consent",
        targetId: context.workspaceId,
        metadata: { enabled },
      });
    }
    return {
      enabled: Boolean(updated.enabled),
      generation: String(updated.generation),
      changedAt: updated.changed_at
        ? performanceDate(updated.changed_at).toISOString()
        : null,
      purgeStatus: await consentPurgeStatus(
        sql,
        context.workspaceId,
        String(updated.generation),
      ),
      changed: true,
    };
  });
}

type LearningRow = Record<string, unknown>;
type LearningWindow = { from: Date; to: Date };
type LearningSegment = Parameters<typeof assessCoverage>[0]["segments"][number];

function learningWindow(row: LearningRow): LearningWindow | null {
  const query = row.canonical_query as { from?: unknown; to?: unknown } | null;
  const from = new Date(String(query?.from)),
    to = new Date(String(query?.to));
  return Number.isFinite(from.getTime()) && to > from ? { from, to } : null;
}

function partitionKey(
  source: unknown,
  dimensionsHash: unknown,
  metric: unknown,
  definition: unknown,
) {
  return JSON.stringify([source, dimensionsHash, metric, definition]);
}

async function readLearningCoverage(
  sql: PerformanceQuery,
  workspace: string,
  sources: string[],
  windows: LearningWindow[],
) {
  const partitions = new Map<string, LearningSegment[]>();
  if (!sources.length || !windows.length) return partitions;
  const from = new Date(Math.min(...windows.map((w) => w.from.getTime())));
  const to = new Date(Math.max(...windows.map((w) => w.to.getTime())));
  const rows =
    await sql`SELECT source_id,metric,definition_version,dimensions_hash,interval_start,interval_end,verified_at,complete,baseline_available
    FROM performance_coverage_segments WHERE workspace_id=${workspace} AND source_id=ANY(${sql.array(sources)}::uuid[])
    AND metric IN ('impressions','likes','comments') AND interval_start < ${to} AND interval_end > ${from}`;
  for (const row of rows) {
    const key = partitionKey(
      row.source_id,
      row.dimensions_hash,
      row.metric,
      row.definition_version,
    );
    const segments = partitions.get(key) ?? [];
    segments.push({
      source_id: performanceString(row.source_id),
      metric: performanceString(row.metric),
      interval_start: performanceDate(row.interval_start),
      interval_end: performanceDate(row.interval_end),
      verified_at: performanceDate(row.verified_at),
      complete: row.complete === true,
      baseline_available: row.baseline_available === true,
    });
    partitions.set(key, segments);
  }
  return partitions;
}

function coveredLearning(
  rows: readonly LearningRow[],
  window: LearningWindow,
  index: Map<string, LearningSegment[]>,
  now: Date,
) {
  const checked = new Set<string>();
  for (const row of rows) {
    const key = partitionKey(
      row.source_id,
      hash(row.dimensions),
      row.metric,
      row.definition_version,
    );
    if (checked.has(key)) continue;
    checked.add(key);
    const segments = (index.get(key) ?? []).filter(
      (segment) =>
        segment.interval_start < window.to &&
        segment.interval_end > window.from,
    );
    if (
      assessCoverage({
        ...window,
        sources: [String(row.source_id)],
        metric: String(row.metric),
        segments,
        now,
      }).state !== "complete"
    )
      return false;
  }
  return checked.size > 0;
}

function rankLearningCandidates(
  rows: readonly LearningRow[],
  dimension: string,
  window: LearningWindow,
) {
  type Candidate = {
    impressions: bigint;
    engagements: bigint;
    missingImpressions: boolean;
    missingEngagements: boolean;
  };
  type Interval = { start: number; end: number };
  const byCandidate = new Map<string, Candidate>();
  const definitions = new Map<string, string>();
  const partitions = new Map<
    string,
    { candidate: Candidate; metrics: Map<string, Interval[]> }
  >();
  const supports = new Map<string, Set<string>>();
  const issues = new Set<ComparisonIssue>();
  function incomplete(candidate: Candidate, metric: string) {
    if (metric === "impressions") candidate.missingImpressions = true;
    else candidate.missingEngagements = true;
  }
  for (const row of rows) {
    const dimensions = row.dimensions as Record<string, string | null>;
    const id = dimensions[dimension],
      metric = String(row.metric),
      definition = String(row.definition_version);
    if (!id || !["impressions", "likes", "comments"].includes(metric)) {
      issues.add("partitions");
      continue;
    }
    const candidate = byCandidate.get(id) ?? {
      impressions: BigInt(0),
      engagements: BigInt(0),
      missingImpressions: false,
      missingEngagements: false,
    };
    byCandidate.set(id, candidate);
    const key = JSON.stringify([row.source_id, hash(dimensions)]);
    const partition = partitions.get(key) ?? {
      candidate,
      metrics: new Map<string, Interval[]>(),
    };
    partitions.set(key, partition);
    // A cumulative-only candidate still belongs in the explanation, but
    // cannot contribute an interval value or disappear from the comparison.
    if (row.observation_kind !== "interval") {
      issues.add("intervals");
      incomplete(candidate, metric);
      continue;
    }
    if (definitions.has(metric) && definitions.get(metric) !== definition)
      issues.add("definitions");
    definitions.set(metric, definition);
    const support = supports.get(id) ?? new Set<string>();
    const otherDimensions = Object.keys(dimensions)
      .filter((key) => key !== dimension)
      .sort()
      .map((key) => [key, dimensions[key]]);
    support.add(JSON.stringify([row.source_id, otherDimensions]));
    supports.set(id, support);
    const intervals = partition.metrics.get(metric) ?? [];
    intervals.push({
      start: performanceDate(row.interval_start).getTime(),
      end: performanceDate(row.interval_end).getTime(),
    });
    partition.metrics.set(metric, intervals);
    if (row.value === null) incomplete(candidate, metric);
    else if (metric === "impressions")
      candidate.impressions += performanceBigInt(row.value);
    else candidate.engagements += performanceBigInt(row.value);
  }
  // A complete series for one candidate cannot stand in for another cohort.
  const [reference, ...rest] = supports.values();
  for (const support of rest) {
    if (
      support.size !== reference.size ||
      [...support].some((key) => !reference.has(key))
    )
      issues.add("partitions");
  }
  for (const { candidate, metrics } of partitions.values()) {
    for (const metric of ["impressions", "likes", "comments"]) {
      const intervals = metrics.get(metric);
      if (!intervals) {
        incomplete(candidate, metric);
        continue;
      }
      let cursor = window.from.getTime();
      for (const { start, end } of intervals.sort(
        (a, b) => a.start - b.start,
      )) {
        if (start !== cursor || end <= start) {
          issues.add("intervals");
          incomplete(candidate, metric);
        }
        cursor = end;
      }
      if (cursor !== window.to.getTime()) {
        issues.add("intervals");
        incomplete(candidate, metric);
      }
    }
  }
  const candidates = [...byCandidate].map(([id, value]) => {
    const exclusions: CandidateExclusion[] = [];
    if (value.missingImpressions) exclusions.push("missing_impressions");
    else if (value.impressions < BigInt(minimumImpressions))
      exclusions.push("low_impressions");
    if (value.missingEngagements) exclusions.push("missing_engagements");
    else if (value.engagements < BigInt(minimumEngagements))
      exclusions.push("low_engagements");
    return { id, ...value, exclusions };
  });
  if (candidates.length < 2) issues.add("too_few");
  if (issues.size || candidates.some((c) => c.exclusions.length))
    return { candidates, issues, winner: null };
  // Compare fractions exactly. A tie below a unique leader is harmless.
  const [first, second] = [...candidates].sort((a, b) => {
    const left = a.engagements * b.impressions,
      right = b.engagements * a.impressions;
    return left === right ? 0 : left > right ? -1 : 1;
  });
  const winner =
    first.engagements * second.impressions >
    second.engagements * first.impressions
      ? first
      : null;
  if (!winner) issues.add("tie");
  return { candidates, issues, winner };
}

async function learningSources(
  sql: PerformanceQuery,
  context: PerformanceActorContext,
  platforms: readonly string[],
) {
  if (!platforms.length) return [];
  // Use the same source lock as page commit, in stable order and before
  // locking any decision. New competitors need not appear in the old evidence.
  const active =
    await sql`SELECT id FROM performance_sources WHERE workspace_id=${context.workspaceId}
      AND provider=ANY(${sql.array([...new Set(platforms)])}::text[]) AND state='active' ORDER BY id FOR SHARE`;
  return currentReadSourceIds(
    context,
    active.map((row) => String(row.id)),
  );
}

async function learningHeads(
  sql: PerformanceQuery,
  workspace: string,
  sources: string[],
  windows: LearningWindow[],
) {
  if (!sources.length || !windows.length) return [];
  const ranges = windows.map(({ from, to }) => ({
    start_at: from,
    end_at: to,
  }));
  // A crossing interval or a cumulative series is incompatible. It must still
  // be present when assessing the comparison so it cannot drop a contender.
  return sql`SELECT r.id,r.source_id,r.metric,r.definition_version,r.value,r.dimensions,r.observation_kind,r.interval_start,r.interval_end,s.provider
    FROM performance_metric_heads h
    JOIN performance_metric_revisions r ON h.workspace_id=r.workspace_id AND h.source_id=r.source_id AND h.logical_key=r.logical_key AND h.revision_id=r.id
    JOIN performance_sources s ON s.workspace_id=r.workspace_id AND s.id=r.source_id AND s.state='active'
    WHERE r.workspace_id=${workspace} AND r.source_id=ANY(${sql.array(sources)}::uuid[])
    AND r.metric IN ('impressions','likes','comments')
    AND EXISTS (SELECT 1 FROM jsonb_to_recordset(${sql.json(ranges)}) AS w(start_at timestamptz,end_at timestamptz)
      WHERE r.interval_start<w.end_at AND r.interval_end>w.start_at)`;
}

function learningPlatform(row: LearningRow) {
  const platform = (row.canonical_query as { platform?: unknown } | null)
    ?.platform;
  return typeof platform === "string" ? platform : null;
}

/** Read the current heads and their precise coverage once for the whole page.
 * The same checks guard proposal and acceptance in the workspace transaction. */
async function learningReadProjection(
  sql: PerformanceQuery,
  context: PerformanceActorContext,
  learnings: readonly LearningRow[],
  lockedSources?: string[],
) {
  const windows = learnings
    .map(learningWindow)
    .filter((window): window is LearningWindow => window !== null);
  const sources =
    lockedSources ??
    (await learningSources(
      sql,
      context,
      learnings
        .map(learningPlatform)
        .filter((platform): platform is string => platform !== null),
    ));
  const revisions = await learningHeads(
    sql,
    context.workspaceId,
    sources,
    windows,
  );
  const byId = new Map(revisions.map((row) => [String(row.id), row]));
  const coverage = await readLearningCoverage(
    sql,
    context.workspaceId,
    sources,
    windows,
  );
  const now = new Date(Date.now());
  return (learning: LearningRow) => {
    const evidenceIds =
      (learning.evidence_revision_ids as string[] | undefined) ?? [];
    const evidence = evidenceIds.flatMap((id) => {
      const row = byId.get(id);
      return row ? [row] : [];
    });
    if (evidence.length !== evidenceIds.length) return "stale";
    if (learning.status !== "ready") return String(learning.status);
    if (learningExpired(learning.computed_at, now.getTime())) return "stale";
    const query = learning.canonical_query as {
      dimension?: unknown;
      winner?: unknown;
      platform?: unknown;
    } | null;
    const window = learningWindow(learning);
    if (
      !query ||
      !window ||
      !["campaignId", "formatId", "avatarId"].includes(
        String(query.dimension),
      ) ||
      typeof query.winner !== "string" ||
      !evidenceIds.length ||
      new Set(evidenceIds).size !== evidenceIds.length ||
      evidence.some((row) => row.provider !== query.platform)
    )
      return "insufficient";
    const pinned = new Set(evidenceIds);
    if (
      revisions.some(
        (row) =>
          row.provider === query.platform &&
          performanceDate(row.interval_start) < window.to &&
          performanceDate(row.interval_end) > window.from &&
          (row.dimensions as Record<string, string | null>)[
            String(query.dimension)
          ] &&
          !pinned.has(String(row.id)),
      )
    )
      return "stale";
    const { winner } = rankLearningCandidates(
      evidence,
      String(query.dimension),
      window,
    );
    if (!winner || winner.id !== query.winner) return "insufficient";
    return coveredLearning(evidence, window, coverage, now) ? "ready" : "stale";
  };
}

async function requireCurrentLearning(
  sql: PerformanceQuery,
  context: PerformanceActorContext,
  learning: LearningRow,
  lockedSources?: string[],
) {
  const project = await learningReadProjection(
    sql,
    context,
    [learning],
    lockedSources,
  );
  if (project(learning) !== "ready")
    throw new PerformanceError(
      "CONFLICT",
      "Learning evidence is stale or insufficient",
      409,
    );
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
  return withPerformanceTx(context.transaction, async (sql) => {
    const sourceIds = await learningSources(sql, context, [input.platform]);
    const rows = await learningHeads(sql, context.workspaceId, sourceIds, [
      input,
    ]);
    const selectedRows = rows.filter(
      (row) =>
        (row.dimensions as Record<string, string | null>)[input.dimension],
    );
    const coverage = await readLearningCoverage(
      sql,
      context.workspaceId,
      sourceIds,
      [input],
    );
    const {
      candidates,
      issues,
      winner: leader,
    } = rankLearningCandidates(selectedRows, input.dimension, input);
    const winner =
      leader &&
      coveredLearning(selectedRows, input, coverage, new Date(Date.now()))
        ? leader
        : null;
    if (leader && !winner) issues.add("coverage");
    const ready = winner !== null;
    const evidenceIds = [
      ...new Set(selectedRows.map((row) => String(row.id))),
    ].sort();
    const evidenceHash = hash({
      evidenceIds,
      from: input.from.toISOString(),
      to: input.to.toISOString(),
      platform: input.platform,
      dimension: input.dimension,
    });
    const query = {
      from: input.from.toISOString(),
      to: input.to.toISOString(),
      platform: input.platform,
      dimension: input.dimension,
      dimensionColumn: input.dimension,
      comparison: {
        unmappedRows: rows.length - selectedRows.length,
        issues: [...issues],
      },
      candidates: candidates.map(
        ({
          id,
          impressions,
          engagements,
          missingImpressions,
          missingEngagements,
          exclusions,
        }) => ({
          id,
          impressions: missingImpressions ? null : impressions.toString(),
          engagements: missingEngagements ? null : engagements.toString(),
          exclusions,
        }),
      ),
      winner: winner?.id ?? null,
      label: "heuristic; not causal or statistical proof",
    };
    const [learning] = await sql`
      INSERT INTO performance_learnings(workspace_id,canonical_query,policy_version,evidence_revision_ids,evidence_hash,numerator,denominator,status)
      VALUES(${context.workspaceId},${sql.json(query)},'heuristic-v1',${sql.array(evidenceIds)}::uuid[],${evidenceHash},${winner?.engagements.toString() ?? null},${winner?.impressions.toString() ?? null},${ready ? "ready" : "insufficient"})
      RETURNING id,status,computed_at,evidence_hash,numerator,denominator`;
    return {
      ...learning,
      numerator: winner?.engagements.toString() ?? null,
      denominator: winner?.impressions.toString() ?? null,
      evidence: {
        candidateCount: candidates.length,
        winner: winner?.id ?? null,
        label: "heuristic; not causal or statistical proof",
      },
      query,
    };
  });
}

export async function listLearnings(context: PerformanceActorContext) {
  return withPerformanceTx(context.transaction, async (sql) => {
    const rows =
      await sql`SELECT id,canonical_query,policy_version,evidence_hash,numerator::text,denominator::text,status,computed_at,evidence_revision_ids FROM performance_learnings WHERE workspace_id=${context.workspaceId} ORDER BY computed_at DESC LIMIT 100`;
    const project = await learningReadProjection(sql, context, rows);
    return rows.map((row) => {
      const { evidence_revision_ids, ...dto } = row;
      return { ...dto, status: project(row) };
    });
  });
}
export async function listDecisions(context: PerformanceActorContext) {
  return withPerformanceTx(context.transaction, async (sql) => {
    const rows =
      await sql`SELECT d.id,d.learning_id,d.state,d.version,d.created_at,d.updated_at,l.canonical_query AS learning_query,l.evidence_hash,l.numerator::text,l.denominator::text,l.status AS learning_status,l.computed_at AS learning_computed_at,l.evidence_revision_ids,o.status AS handoff_status,o.acknowledgment_id,o.sanitized_error,c.id AS planning_campaign_id,
        d.actor_id,o.id AS outbox_id,o.payload,o.request_key,o.evidence_hash AS outbox_hash,o.authorization_version,o.attempts,
        extract(epoch FROM o.lease_until)::text AS lease_boundary,o.lease_until <= clock_timestamp() AS lease_expired
      FROM performance_decisions d
      LEFT JOIN performance_handoff_outbox o ON o.workspace_id=d.workspace_id AND o.decision_id=d.id
      LEFT JOIN planning_recommendation_receipts r ON r.workspace_id=d.workspace_id
        AND d.state='handed_off' AND o.status='acknowledged'
        AND r.id::text=o.acknowledgment_id AND r.request_key::text=o.request_key
        AND r.recommendation_id=d.id AND r.source_version=o.evidence_hash
      LEFT JOIN planning_campaigns c ON c.workspace_id=r.workspace_id AND c.id=r.campaign_id
      JOIN performance_learnings l ON l.workspace_id=d.workspace_id AND l.id=d.learning_id
      WHERE d.workspace_id=${context.workspaceId} ORDER BY d.updated_at DESC LIMIT 100`;
    const learnings = rows.map((row) => ({
      status: row.learning_status,
      computed_at: row.learning_computed_at,
      canonical_query: row.learning_query,
      evidence_revision_ids: row.evidence_revision_ids,
    }));
    const project = await learningReadProjection(sql, context, learnings);
    const receipts = await pendingReceipts(
      sql,
      context.workspaceId,
      rows
        .filter(
          (row) =>
            row.state === "accepted" &&
            (row.handoff_status === "queued" ||
              row.handoff_status === "running"),
        )
        .map((row) => String(row.id)),
    );
    return rows.map((row, index) => {
      const {
        evidence_revision_ids,
        learning_computed_at,
        planning_campaign_id,
        actor_id,
        outbox_id,
        payload,
        request_key,
        outbox_hash,
        authorization_version,
        attempts,
        lease_boundary,
        lease_expired,
        ...dto
      } = row;
      dto.learning_status = project(learnings[index]);
      // A proposed decision remains dismissible even when its evidence fails.
      // Real handed-off drafts retain their historical destination.
      if (dto.learning_status !== "ready" && dto.state === "accepted")
        dto.state = "blocked";
      const destination: PerformancePlanningDestination = {
        planningCampaignId:
          typeof planning_campaign_id === "string"
            ? planning_campaign_id
            : null,
      };
      if (
        dto.state === "accepted" &&
        dto.learning_status === "ready" &&
        (row.handoff_status === "queued" || row.handoff_status === "running")
      ) {
        const command = planningDraftCommand(
          String(row.id),
          String(row.evidence_hash),
          row.learning_query as Parameters<typeof planningDraftCommand>[2],
          context.membershipVersion,
        );
        const handoffRecovery = pendingDraftReview(
          context,
          Number(row.version),
          actor_id,
          command,
          row,
          receipts.get(command.requestKey),
        );
        return { ...dto, ...destination, handoffRecovery };
      }
      return { ...dto, ...destination };
    });
  });
}

export async function proposeDecision(
  context: PerformanceActorContext,
  learningId: string,
) {
  return withPerformanceTx(context.transaction, async (sql) => {
    const [learning] =
      await sql`SELECT evidence_revision_ids,canonical_query,status,computed_at FROM performance_learnings WHERE workspace_id=${context.workspaceId} AND id=${learningId}`;
    if (learning?.status !== "ready")
      throw new PerformanceError("NOT_FOUND", "Ready learning not found", 404);
    await requireCurrentLearning(sql, context, learning);
    const [row] =
      await sql`INSERT INTO performance_decisions(workspace_id,learning_id,actor_id)
      SELECT ${context.workspaceId},l.id,${context.actorId} FROM performance_learnings l
      WHERE l.workspace_id=${context.workspaceId} AND l.id=${learningId} AND l.status='ready'
      RETURNING id,learning_id,state,version,created_at`;
    if (!row)
      throw new PerformanceError("NOT_FOUND", "Ready learning not found", 404);
    return row;
  });
}

export async function transitionDecision(
  context: PerformanceActorContext,
  decisionId: string,
  expectedVersion: number,
  nextState: "accepted" | "dismissed" | "resume",
  planningHandoff?: PlanningHandoffPort,
  expectedReview?: string,
): Promise<Record<string, unknown> & PerformancePlanningDestination> {
  return withPerformanceTx(context.transaction, async (sql) => {
    const [evidence] =
      await sql`SELECT l.evidence_revision_ids,l.canonical_query,l.status
      FROM performance_decisions d JOIN performance_learnings l ON l.workspace_id=d.workspace_id AND l.id=d.learning_id
      WHERE d.workspace_id=${context.workspaceId} AND d.id=${decisionId}`;
    if (!evidence)
      throw new PerformanceError("NOT_FOUND", "Decision not found", 404);
    const evidenceIds = (evidence.evidence_revision_ids as string[]) ?? [];
    const evidencePlatform = learningPlatform(evidence);
    const sources =
      nextState !== "dismissed" && evidencePlatform
        ? await learningSources(sql, context, [evidencePlatform])
        : [];
    const window = learningWindow(evidence);
    const [decision] =
      await sql`SELECT d.id,d.learning_id,d.state,d.version,d.actor_id,l.status AS learning_status,l.evidence_hash,l.canonical_query,l.computed_at,l.evidence_revision_ids
      FROM performance_decisions d JOIN performance_learnings l ON l.workspace_id=d.workspace_id AND l.id=d.learning_id
      WHERE d.workspace_id=${context.workspaceId} AND d.id=${decisionId} FOR UPDATE OF d,l`;
    if (!decision)
      throw new PerformanceError("NOT_FOUND", "Decision not found", 404);
    if (Number(decision.version) !== expectedVersion)
      throw new PerformanceError("CONFLICT", "Decision version changed", 409);
    const recovering = nextState === "resume";
    if (decision.state !== (recovering ? "accepted" : "proposed"))
      throw new PerformanceError(
        "CONFLICT",
        "Decision is already terminal",
        409,
      );
    if (nextState === "dismissed") {
      const [row] =
        await sql`UPDATE performance_decisions SET state='dismissed',version=version+1,updated_at=now()
        WHERE workspace_id=${context.workspaceId} AND id=${decisionId} RETURNING id,state,version`;
      if (context.transaction)
        await appendAudit(context.transaction as AppTx, {
          workspaceId: workspaceId(context.workspaceId),
          actorUserId: userId(context.actorId),
          actorKind: "user",
          action: "performance.decision.transitioned",
          targetType: "performance_decision",
          targetId: decisionId,
          metadata: { to: "dismissed" },
        });
      return { ...row, planningCampaignId: null };
    }
    if (
      decision.learning_status !== "ready" ||
      learningExpired(decision.computed_at)
    )
      throw new PerformanceError("CONFLICT", "Learning evidence is stale", 409);
    if (!window || evidenceIds.length === 0)
      throw new PerformanceError(
        "CONFLICT",
        "Learning evidence is incomplete",
        409,
      );
    await requireCurrentLearning(
      sql,
      context,
      {
        ...decision,
        status: decision.learning_status,
      },
      sources,
    );
    if (!planningHandoff || !context.transaction)
      throw new PerformanceError(
        "UPSTREAM_FAILED",
        "Planning shared transaction adapter is unavailable",
        503,
      );
    if (!context.workspaceContext)
      throw new PerformanceError(
        "UPSTREAM_FAILED",
        "Identity workspace context is unavailable for Planning acceptance",
        503,
      );
    const command = planningDraftCommand(
      decisionId,
      String(decision.evidence_hash),
      decision.canonical_query as Parameters<typeof planningDraftCommand>[2],
      context.membershipVersion,
    );
    const { requestKey, payload } = command;
    if (recovering) {
      const [pending] =
        await sql`SELECT id AS outbox_id,status AS handoff_status,acknowledgment_id,
        request_key,payload,evidence_hash AS outbox_hash,authorization_version,attempts,
        extract(epoch FROM lease_until)::text AS lease_boundary,lease_until <= clock_timestamp() AS lease_expired
        FROM performance_handoff_outbox WHERE workspace_id=${context.workspaceId} AND decision_id=${decisionId}
        FOR UPDATE`;
      const receipts = await pendingReceipts(sql, context.workspaceId, [
        decisionId,
      ]);
      const reviewed =
        pending &&
        pendingDraftReview(
          context,
          expectedVersion,
          decision.actor_id,
          command,
          pending,
          receipts.get(decisionId),
        );
      if (
        !context.permissions.has("performance:write") ||
        !reviewed ||
        learningExpired(decision.computed_at) ||
        reviewed.review !== expectedReview
      )
        throw new PerformanceError(
          "CONFLICT",
          "The pending handoff changed. Review its current status.",
          409,
        );
    }
    const ack = await planningHandoff.acceptRecommendation({
      transaction: context.transaction,
      context: context.workspaceContext,
      command,
    });
    if (recovering && learningExpired(decision.computed_at))
      throw new PerformanceError(
        "CONFLICT",
        "Learning evidence expired during recovery.",
        409,
      );
    const [row] =
      await sql`UPDATE performance_decisions SET state='handed_off',version=version+1,updated_at=now()
      WHERE workspace_id=${context.workspaceId} AND id=${decisionId} RETURNING id,state,version`;
    if (recovering) {
      // This outbox is locked until the Planning effect, receipt, decision
      // and audit commit together. A live worker lease is never displaced.
      const [updated] = await sql`UPDATE performance_handoff_outbox
        SET status='acknowledged',acknowledgment_id=${ack.acknowledgmentId},lease_until=NULL,sanitized_error=NULL,updated_at=clock_timestamp()
        WHERE workspace_id=${context.workspaceId} AND decision_id=${decisionId}
          AND ((status='queued' AND lease_until IS NULL) OR (status='running' AND lease_until<=clock_timestamp()))
          AND acknowledgment_id IS NULL RETURNING id`;
      if (!updated)
        throw new PerformanceError(
          "CONFLICT",
          "The pending handoff changed.",
          409,
        );
    } else
      await sql`INSERT INTO performance_handoff_outbox(workspace_id,decision_id,request_key,payload,evidence_hash,authorization_version,status,acknowledgment_id)
      VALUES(${context.workspaceId},${decisionId},${requestKey},${sql.json(payload)},${decision.evidence_hash},${context.membershipVersion},'acknowledged',${ack.acknowledgmentId})`;
    if (context.transaction)
      await appendAudit(context.transaction as AppTx, {
        workspaceId: workspaceId(context.workspaceId),
        actorUserId: userId(context.actorId),
        actorKind: "user",
        action: recovering
          ? "performance.decision.resumed"
          : "performance.decision.transitioned",
        targetType: "performance_decision",
        targetId: decisionId,
        metadata: recovering
          ? { replayed: ack.replayed }
          : { to: "handed_off" },
      });
    // Resolve the real receipt in the same AppTx. Acknowledgment IDs identify
    // receipts, and legacy unmatched acknowledgments never become draft IDs.
    const [destinationRow] = await sql`SELECT c.id AS planning_campaign_id
      FROM performance_decisions d
      JOIN performance_handoff_outbox o ON o.workspace_id=d.workspace_id AND o.decision_id=d.id
      JOIN planning_recommendation_receipts r ON r.workspace_id=d.workspace_id
        AND r.id::text=o.acknowledgment_id AND r.request_key::text=o.request_key
        AND r.recommendation_id=d.id AND r.source_version=o.evidence_hash
      JOIN planning_campaigns c ON c.workspace_id=r.workspace_id AND c.id=r.campaign_id
      WHERE d.workspace_id=${context.workspaceId} AND d.id=${decisionId}
        AND d.state='handed_off' AND o.status='acknowledged'`;
    const destination: PerformancePlanningDestination = {
      planningCampaignId:
        typeof destinationRow?.planning_campaign_id === "string"
          ? destinationRow.planning_campaign_id
          : null,
    };
    if (recovering && !destination.planningCampaignId)
      throw new PerformanceError(
        "CONFLICT",
        "The Planning receipt could not be verified.",
        409,
      );
    return {
      ...row,
      ...destination,
      acknowledgmentId: ack.acknowledgmentId,
      replayed: ack.replayed,
    };
  });
}

export async function claimOutboxBatch(
  limit = 10,
  leaseSeconds = 60,
  transaction?: unknown,
) {
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    !Number.isInteger(leaseSeconds) ||
    leaseSeconds < 10 ||
    leaseSeconds > 300
  )
    throw new Error("invalid worker bounds");
  return withPerformanceTx(
    transaction,
    async (sql) => sql`
    WITH candidates AS (SELECT id FROM performance_handoff_outbox WHERE status='queued' OR (status='running' AND lease_until < now())
      ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT ${limit})
    UPDATE performance_handoff_outbox o SET status='running',attempts=o.attempts+1,lease_until=now()+(${leaseSeconds} * interval '1 second'),updated_at=now()
      FROM candidates c WHERE o.id=c.id RETURNING o.id,o.workspace_id,o.decision_id,o.request_key,o.payload,o.evidence_hash,o.authorization_version,o.attempts
  `,
  );
}

export async function assertConfiguredMetricsDispatch(input: {
  transaction: import("@/lib/db").AppTx;
  workspaceId: string;
  sourceId: string;
  runId: string;
  fence: number;
  configurationRevision: number;
  upstreamBindingRevision: string;
  deadline: number;
}) {
  return withPerformanceTx(input.transaction, async (unbounded) => {
    const sql = consentJobQueryBudget(unbounded, input.deadline);
    const [row] =
      await sql`SELECT r.id,r.lease_until FROM performance_sync_runs r JOIN performance_sources s ON s.workspace_id=r.workspace_id AND s.id=r.source_id WHERE r.workspace_id=${input.workspaceId} AND r.id=${input.runId} AND r.source_id=${input.sourceId} AND r.status='running' AND r.lease_fence=${input.fence} AND r.lease_until>clock_timestamp() AND r.configuration_revision=${input.configurationRevision} AND r.upstream_binding_revision=${input.upstreamBindingRevision} AND r.fetch_generation=s.fetch_generation AND s.state='active' AND s.current_metrics_configuration_revision=r.configuration_revision FOR UPDATE OF r,s`;
    if (!row)
      throw new PerformanceError(
        "CONFLICT",
        "Sync dispatch is expired or superseded",
        409,
      );
    return performanceDate(row.lease_until).getTime();
  });
}
