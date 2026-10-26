import "server-only";
import {
  PerformanceError,
  type PerformanceImportAuthorityPort,
} from "../domain/contracts";
import { withPerformanceTx } from "./database";
import {
  currentPerformanceContext,
  currentPerformanceSourceImportScope,
} from "./identity-runtime";

/**
 * The signed route establishes a source-specific server capability. This
 * adapter binds that proof to the live source, namespace and consent row in
 * the same AppTx used by the import repositories.
 */
export const performanceImportAuthority: PerformanceImportAuthorityPort = {
  async authorize(request, operation, sourceId) {
    const context = currentPerformanceContext();
    const grant = currentPerformanceSourceImportScope(request);
    if (!context?.transaction || !grant)
      throw new PerformanceError(
        "IDENTITY_UNAVAILABLE",
        "Import requires a signed server source grant",
        503,
      );
    if (
      grant.sourceId !== sourceId ||
      grant.operation !== operation ||
      !context.permissions.has("performance:ingest")
    )
      throw new PerformanceError(
        "FORBIDDEN",
        "Source grant does not authorize this import",
        403,
      );
    return withPerformanceTx(context.transaction, async (sql) => {
      const [source] =
        await sql`SELECT id,token_namespace_id FROM performance_sources
        WHERE workspace_id=${context.workspaceId} AND id=${sourceId} AND state='active' FOR SHARE`;
      if (
        !source ||
        (source.token_namespace_id ?? null) !== grant.tokenNamespaceId
      )
        throw new PerformanceError("NOT_FOUND", "Source not found", 404);
      const [consent] =
        await sql`SELECT enabled,generation FROM performance_attribution_consent
        WHERE workspace_id=${context.workspaceId} FOR UPDATE`;
      const enabled = Boolean(consent?.enabled);
      if (operation === "touchpoints" && !enabled)
        throw new PerformanceError(
          "FORBIDDEN",
          "Attribution consent is disabled",
          403,
        );
      const [inserted] = await sql`INSERT INTO performance_source_import_nonces(
          workspace_id,source_id,nonce,operation,request_hash,idempotency_key)
        VALUES(${context.workspaceId},${sourceId},${grant.nonce},${operation},${grant.requestHash},${grant.idempotencyKey})
        ON CONFLICT(workspace_id,source_id,nonce) DO NOTHING RETURNING nonce`;
      if (!inserted) {
        const [prior] = await sql`SELECT operation,request_hash,idempotency_key
          FROM performance_source_import_nonces WHERE workspace_id=${context.workspaceId}
            AND source_id=${sourceId} AND nonce=${grant.nonce} FOR UPDATE`;
        if (
          !prior ||
          prior.operation !== operation ||
          prior.request_hash !== grant.requestHash ||
          prior.idempotency_key !== grant.idempotencyKey
        )
          throw new PerformanceError(
            "CONFLICT",
            "Source nonce was already used for different content",
            409,
          );
      }
      const tokenNamespaceId = source.token_namespace_id
        ? String(source.token_namespace_id)
        : null;
      return {
        context,
        sourceId: String(source.id),
        tokenNamespaceId,
        consentGeneration: Number(consent?.generation ?? 0),
        attributionAllowed: enabled && Boolean(tokenNamespaceId),
      };
    });
  },
};
