import { readFileSync } from "node:fs";
import type { ResearchFixture } from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";

export async function applyAdvertisingMetricsNativeCandidate(
  fixture: ResearchFixture,
): Promise<void> {
  const sql = readFileSync(
    "src/modules/advertising/infrastructure/staging/0030a_metrics_metadata.sql",
    "utf8",
  );
  const journal = JSON.parse(
    readFileSync("drizzle/meta/_journal.json", "utf8"),
  ) as { entries: Array<{ tag: string }> };
  const registered = journal.entries.find((entry) =>
    entry.tag.startsWith("0030_"),
  );
  const [existing] =
    await fixture.client`SELECT count(*)::int AS count FROM pg_tables WHERE schemaname=${fixture.namespace} AND tablename='advertising_metrics_metadata_evidence'`;
  if (registered) {
    if (
      existing.count !== 1 ||
      !readFileSync(`drizzle/${registered.tag}.sql`, "utf8").includes(sql)
    )
      throw new Error("registered_metrics_metadata_body_mismatch");
    return;
  }
  if (existing.count !== 0)
    throw new Error("unregistered_metrics_metadata_already_present");
  for (const statement of sql.split("--> statement-breakpoint"))
    if (statement.trim()) await fixture.client.unsafe(statement);
}
