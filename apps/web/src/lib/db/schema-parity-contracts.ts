/** Shared by generation admission and native ledger admission. Never permits paths. */
export const migrationNamePattern = /^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/u;
export const registeredMigrationTagPattern =
  /^\d{4,}_[a-zA-Z0-9_][a-zA-Z0-9_-]*$/u;
