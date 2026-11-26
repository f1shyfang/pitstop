import { readFile } from "node:fs/promises";

const accountStart =
  "ALTER TABLE publishing_accounts ADD COLUMN revision bigint NOT NULL DEFAULT 1\n";
const firstForeignKey =
  "  ADD CONSTRAINT publishing_pilot_flow_scope_fk FOREIGN KEY(pilot_grant_id,workspace_id)";
const lastColumn = "  ADD COLUMN pilot_terminal_result_id uuid,";
/** Historical component fixtures intentionally do not install pilot policy,
 * capacity guards or completion proofs. Keep their SQL column shape compatible
 * with the current typed model by reusing only actual canonical0026 column DDL.
 * Full registered19 native migrations remain the authority for pilot behavior. */
export function publishingConnectionComponentColumnSql(
  canonical: string,
): string {
  const start = canonical.indexOf(accountStart),
    end = canonical.indexOf(firstForeignKey);
  if (
    start < 0 ||
    end <= start ||
    canonical.indexOf(accountStart, start + 1) !== -1 ||
    canonical.indexOf(firstForeignKey, end + 1) !== -1
  )
    throw new Error("publishing_component_column_markers_changed");
  const prefix = canonical.slice(start, end).trimEnd();
  if (
    !prefix.endsWith(lastColumn) ||
    (prefix.match(/^ALTER TABLE /gm) ?? []).length !== 2 ||
    !prefix.includes("\nALTER TABLE publishing_connections_oauth\n") ||
    /\b(?:CREATE|REFERENCES|FOREIGN KEY|TRIGGER|FUNCTION|INSERT|UPDATE|DELETE)\b/u.test(
      prefix,
    )
  )
    throw new Error("publishing_component_column_prefix_changed");
  return `${prefix.slice(0, -1)};`;
}
let shape: Promise<string> | undefined;
export async function applyPublishingConnectionComponentColumns(database: {
  exec: (sql: string) => Promise<unknown>;
}): Promise<void> {
  shape ??= readFile(
    new URL(
      "../../../../drizzle/0026_pilot_publishing_connections.sql",
      import.meta.url,
    ),
    "utf8",
  ).then(publishingConnectionComponentColumnSql);
  await database.exec(await shape);
}
