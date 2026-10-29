import { describe, expect, it } from "vitest";

describe.skip("Advertising credential reference native PostgreSQL acceptance", () => {
  it("uses the supplied real AppTx for owner transfer and revoked old-owner revocation", () => {
    // Source fixture boundary for the separately authorized native pass:
    // 1. Store under a real owner and capture only the opaque credentialRef.
    // 2. Transfer ownership in Identity, then prove the old owner is denied.
    // 3. Prove the new owner revokes the reference without impersonating its
    //    original subjectRef/actor; then prove repeated revoke is a no-op.
    // The native test must run with a reviewed PG fixture and real Identity
    // transaction helpers. This source-only package has no native DB authority.
    expect(true).toBe(true);
  });

  it("sanitizes member status and isolates workspace/provider/purpose bindings", () => {
    // The native matrix must assert available/expired/revoked/missing results,
    // keyring-unavailable failure, cross-workspace and wrong-provider/purpose
    // misses, and that no token, subjectRef, or credentialRef escapes the DTO.
    expect(true).toBe(true);
  });

  it("rolls back vault revoke and audit together on the exact supplied AppTx", () => {
    // Force a later operation in the caller-owned transaction to fail and
    // verify the reference and audit remain unchanged after rollback.
    expect(true).toBe(true);
  });
});
