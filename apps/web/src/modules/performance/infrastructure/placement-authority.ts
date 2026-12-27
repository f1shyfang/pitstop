import "server-only";
import { hasPublishedYouTubePlacements } from "@/modules/publishing/infrastructure/metrics-placements";
import {
  PerformanceError,
  type PerformancePlacementPort,
} from "../domain/contracts";
import { createDefaultMetricsRuntime } from "./metrics-runtime";

export const performancePlacementAuthority: PerformancePlacementPort = {
  async assertPlacements(actor, sourceId, clicks) {
    const { transaction, importPrincipal: context } = actor;
    if (
      !transaction ||
      !context ||
      context.workspaceId !== actor.workspaceId ||
      context.initiatorUserId !== actor.actorId
    )
      throw new PerformanceError(
        "FORBIDDEN",
        "Signed placement authority required",
        403,
      );
    const runtime = createDefaultMetricsRuntime();
    const configuration = await runtime.store.configuration.current(
      transaction,
      context,
      sourceId,
    );
    if (configuration?.provider !== "youtube")
      throw new PerformanceError(
        "UPSTREAM_FAILED",
        "Placement authority is unavailable for this source",
        503,
      );
    // Verify the current owner and credential revision even for a watermark-only batch.
    const {
      workspaceId,
      configurationRevision,
      upstreamBindingRevision,
      upstreamAccountId,
    } = configuration;
    if (
      !(await runtime.connections.verifyBinding({
        transaction,
        context,
        pin: {
          workspaceId,
          sourceId,
          configurationRevision,
          upstreamBindingRevision,
        },
      })) ||
      !(await hasPublishedYouTubePlacements(
        transaction,
        workspaceId,
        upstreamAccountId,
        clicks,
      ))
    )
      throw new PerformanceError(
        "NOT_FOUND",
        "Published placement not found",
        404,
      );
  },
};
