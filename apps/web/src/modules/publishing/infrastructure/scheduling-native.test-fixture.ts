import { realpath } from "node:fs/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "@/lib/db/schema";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";

const isolatedUrl = process.env.PUBLISHING_SCHEDULING_TEST_DATABASE_URL;
const localUrl = process.env.SLOWLANE_SCHEDULING_TEST_DATABASE_URL;
const localDirectory = process.env.SLOWLANE_SCHEDULING_TEST_DATA_DIR;
if (Boolean(localUrl) !== Boolean(localDirectory))
  throw new Error(
    "Set both SLOWLANE_SCHEDULING_TEST_DATABASE_URL and SLOWLANE_SCHEDULING_TEST_DATA_DIR to run local scheduling tests.",
  );
if (localUrl && isolatedUrl)
  throw new Error("Choose only one scheduling test database.");

export const schedulingConfigured = Boolean(isolatedUrl || localUrl);
export type SchedulingDatabase = Pick<
  ResearchFixture,
  "client" | "db" | "close"
>;

export async function openSchedulingDatabase(): Promise<SchedulingDatabase> {
  // The guarded allocation owns an isolated schema with the full journal.
  if (isolatedUrl) return openResearchFixture(isolatedUrl);
  // Preserve the existing opt-in for pre-migrated, locally attested servers.
  if (!localUrl || !localDirectory)
    throw new Error("Native scheduling target was not configured");
  const client = postgres(localUrl, {
    max: 6,
    prepare: false,
    connect_timeout: 5,
  });
  const close = () => client.end({ timeout: 5 });
  try {
    const [server] = await client<{ data_directory: string }[]>`
      SELECT current_setting('data_directory') AS data_directory
    `;
    if (
      !server ||
      (await realpath(server.data_directory)) !==
        (await realpath(localDirectory))
    )
      throw new Error("Unverified scheduling PostgreSQL data directory");
    return { client, db: drizzle(client, { schema }), close };
  } catch (error) {
    await close();
    throw error;
  }
}
