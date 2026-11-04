const serviceRoutes = new Set([
  "/api/internal/relay/pricing",
  "/api/internal/creative/runner",
  "/api/internal/creative/outbound/run",
  "/api/internal/creative/outbound/reconcile",
  "/api/internal/creative/media-recovery",
  "/api/internal/brand/refresh-jobs",
  "/api/internal/jobs/advertising/run",
  "/api/internal/jobs/identity-invitations/run",
  "/api/planning/internal/run",
  "/api/provisioning/internal/run",
  "/api/billing/internal/run",
  "/api/intelligence/internal/worker",
  "/api/billing/webhooks/stripe",
]);

export function isServiceRoute(pathname: string): boolean {
  return serviceRoutes.has(pathname);
}
