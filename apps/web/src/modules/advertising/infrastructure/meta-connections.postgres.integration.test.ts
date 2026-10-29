import { describe, it } from "vitest";

/**
 * Native acceptance remains held until Root grants an isolated schema/role,
 * OID/manifest and provider/keyring fixture. These are tracked SQL regressions,
 * not passing source-only evidence.
 */
describe("Advertising Meta lifecycle PostgreSQL regressions (Root fixture required)", () => {
  it.todo(
    "atomically commits the credential vault, connection, account selectors and audit; injects a mid-write failure and proves all writes roll back",
  );
  it.todo(
    "races two serialized workspace starts, then proves superseded and disconnected callback flows cannot complete",
  );
  it.todo(
    "rechecks workspace version, membership row identity, owner and session after transfer-away/back and remove/rejoin sequences",
  );
  it.todo(
    "lists selectors only for a usable vault credential and current completed flow; attaches once and allows only exact same-session replay",
  );
  it.todo(
    "disconnects an already-disconnected connection while cancelling its pending selectors/flow, then proves callback cannot resurrect it",
  );
  it.todo(
    "with no decryption key, uses the owner-authorized Publishing by-reference facade to revoke the local vault row atomically with the Advertising detach",
  );
  it.todo(
    "fences expired callback and selection operations after workspace-lock waits and sanitizes global provider-subject unique races",
  );
});
