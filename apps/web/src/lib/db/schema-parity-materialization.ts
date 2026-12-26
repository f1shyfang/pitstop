import assert from "node:assert/strict";

/**
 * Reorder only the disposable Drizzle model. Keep the generated SQL and the
 * canonical migration history byte-for-byte intact for the audit.
 */
export function orderParityModel(statements: string[], serverVersion: string) {
  const tables = statements.filter(
    (statement) =>
      !/^(?:ALTER TABLE|CREATE (?:UNIQUE )?INDEX)/u.test(statement),
  );
  // PG18 allocates schema-wide names for NOT NULL constraints. These two
  // table names truncate to the same prefix for created_transaction_id.
  // Replay 0035's creation order so the native suffixes match on both sides.
  // Never remove or rename constraints in the catalog comparison.
  let capacityTableOrderRestored = false;
  if (/^18\d{4}$/u.test(serverVersion)) {
    const position = (table: string) =>
      tables.findIndex((sql) => sql.startsWith(`CREATE TABLE "${table}" (`));
    const receipts = position("advertising_campaign_capacity_receipts");
    const requests = position("advertising_campaign_capacity_requests");
    if (receipts >= 0 && requests > receipts) {
      capacityTableOrderRestored = true;
      [tables[receipts], tables[requests]] = [
        tables[requests],
        tables[receipts],
      ];
    }
  }
  const ordered = [
    ...tables,
    ...statements.filter((s) => /^CREATE (?:UNIQUE )?INDEX/u.test(s)),
    ...statements.filter((s) => /^ALTER TABLE/u.test(s)),
  ];
  assert.equal(ordered.length, statements.length);
  assert.deepEqual([...ordered].sort(), [...statements].sort());
  return { ordered, capacityTableOrderRestored };
}
