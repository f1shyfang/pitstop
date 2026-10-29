import { describe, it } from "vitest";

describe("Advertising credential reference native PostgreSQL acceptance", () => {
  it.todo(
    "runs current owner transfer, revoked old-owner denial, and current-owner revoke without impersonation on real Identity/AppTx",
  );
  it.todo(
    "checks member/outsider and cross-workspace/provider/purpose isolation with sanitized statuses",
  );
  it.todo(
    "checks available/expired/revoked/missing status and fails closed for tampering and unavailable or throwing keyrings",
  );
  it.todo(
    "checks no-key idempotent revocation and caller-owned AppTx plus audit rollback",
  );
});
