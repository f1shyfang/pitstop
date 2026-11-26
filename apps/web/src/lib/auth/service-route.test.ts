import { describe, expect, it } from "vitest";
import { isServiceRoute } from "./service-route";

describe("service-authenticated routes", () => {
  it.each([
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
    "/api/workspaces/10000000-0000-4000-8000-000000000001/performance/touchpoints/import",
    "/api/workspaces/10000000-0000-4000-8000-000000000001/performance/conversions/import",
    "/api/workspaces/10000000-0000-4000-8000-000000000001/performance/conversions/adjustments/import",
    "/api/billing/webhooks/stripe",
  ])("allows %s to reach its token or signature authentication", (path) => {
    expect(isServiceRoute(path)).toBe(true);
  });
  it.each([
    "/home",
    "/api/internal/relay/pricing/extra",
    "/api/identity/me",
    "/api/chat",
    "/api/performance/jobs/extra",
    "/api/performance/touchpoints/import",
    "/api/performance/conversions/import",
    "/api/workspaces/not-a-uuid/performance/touchpoints/import",
    "/api/workspaces/10000000-0000-4000-8000-000000000001/performance/consent",
    "/api/workspaces/10000000-0000-4000-8000-000000000001/performance/conversions/adjustments/import/extra",
    "/api/datasets/workspaces",
    "/api/internal/jobs/advertising/run/extra",
    "/api/internal/jobs/publishing/oauth-expiry/extra",
    "/api/internal/jobs/publishing/run/extra",
    "/api/billing/webhooks/stripe/extra",
  ])("keeps interactive session protection for %s", (path) => {
    expect(isServiceRoute(path)).toBe(false);
  });
});
