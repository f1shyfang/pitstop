const serviceRoutes = new Set([
  "/api/internal/relay/pricing",
  "/api/internal/creative/runner",
  "/api/internal/creative/outbound/run",
  "/api/internal/creative/outbound/reconcile",
  "/api/internal/creative/media-recovery",
  "/api/internal/brand/refresh-jobs",
  "/api/internal/jobs/advertising/run",
  "/api/internal/jobs/publishing/oauth-expiry",
  "/api/internal/jobs/publishing/run",
  "/api/internal/jobs/identity-invitations/run",
  "/api/planning/internal/run",
  "/api/provisioning/internal/run",
  "/api/billing/internal/run",
  "/api/intelligence/internal/worker",
  "/api/performance/jobs",
  "/api/billing/webhooks/stripe",
]);

const signedPerformanceImportRoute =
  /^\/api\/workspaces\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/performance\/(?:touchpoints|conversions(?:\/adjustments)?)\/import$/iu;

export function isServiceRoute(pathname: string): boolean {
  return (
    serviceRoutes.has(pathname) || signedPerformanceImportRoute.test(pathname)
  );
}

export function isProviderMediaRoute(
  pathname: string,
  method: string,
): boolean {
  return (
    pathname === "/api/creative/provider-media" &&
    (method === "GET" || method === "HEAD")
  );
}
