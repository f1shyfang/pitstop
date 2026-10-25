import "server-only";
import {
  PerformanceError,
  type PerformanceImportAuthorityPort,
} from "../domain/contracts";
import { withPerformanceTx } from "./database";
import { currentPerformanceContext } from "./identity-runtime";

/** Owner-session integration authority; source, consent and membership are rechecked in Identity's AppTx. */
export const performanceImportAuthority: PerformanceImportAuthorityPort = {
  async authorize(_request, operation, sourceId) {
    const context = currentPerformanceContext();
    if (!context?.transaction)
      throw new PerformanceError(
        "IDENTITY_UNAVAILABLE",
        "Import requires an authenticated workspace owner",
        503,
      );
    if (!context.permissions.has("performance:ingest"))
      throw new PerformanceError(
        "FORBIDDEN",
        "Import permission is required",
        403,
      );
    const [source] = await withPerformanceTx(
      context.transaction,
      (sql) => sql`SELECT id,token_namespace_id FROM performance_sources
        WHERE workspace_id=${context.workspaceId} AND id=${sourceId} AND state='active' FOR SHARE`,
    );
    if (!source)
      throw new PerformanceError("NOT_FOUND", "Source not found", 404);
    const [consent] = await withPerformanceTx(
      context.transaction,
      (
        sql,
      ) => sql`SELECT enabled,generation FROM performance_attribution_consent
        WHERE workspace_id=${context.workspaceId} FOR UPDATE`,
    );
    const enabled = Boolean(consent?.enabled);
    if (operation === "touchpoints" && !enabled)
      throw new PerformanceError(
        "FORBIDDEN",
        "Attribution consent is disabled",
        403,
      );
    return {
      context,
      sourceId: String(source.id),
      tokenNamespaceId: source.token_namespace_id
        ? String(source.token_namespace_id)
        : null,
      consentGeneration: Number(consent?.generation ?? 0),
      attributionAllowed: enabled && Boolean(source.token_namespace_id),
    };
  },
};
