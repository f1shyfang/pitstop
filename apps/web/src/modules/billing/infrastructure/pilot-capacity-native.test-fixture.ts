import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { vi } from "vitest";
import { closeDb, getDb } from "@/lib/db";
import { openResearchFixture } from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { assertCreativeDeletionTestTarget } from "@/test/creative-deletion-native-target";

export const capacityUrl = process.env.PILOT_CAPACITY_CANONICAL_URL;
if (capacityUrl !== undefined) {
  for (const name of [
    "TEST_DATABASE_URL",
    "TEST_DATABASE_URL_UNPOOLED",
    "PILOT_INTELLIGENCE_OWNER_TEST_DATABASE_URL",
    "PILOT_INTELLIGENCE_OWNER_FAULT_TEST_DATABASE_URL",
    "PILOT_COMPETITOR_RECOVERY_TEST_DATABASE_URL",
    "PILOT_EXPECT_PREMIGRATION_ARCHIVE_REJECTION",
  ])
    assert(
      process.env[name] === undefined,
      "Pilot capacity requires a single dedicated allocation",
    );
  assertCreativeDeletionTestTarget(capacityUrl);
}

// Retain the original dedicated rehearsal. Other URLs must enter through the
// separate opt-in and pass the shared disposable CI / operator allocation check.
export async function openPilotCapacityFixture(
  raw: string,
  prefixLength?: number,
) {
  const url = new URL(raw);
  if (capacityUrl) assert.equal(raw, capacityUrl);
  else
    assert(
      url.hostname === "127.0.0.1" &&
        url.port === "55484" &&
        url.pathname === "/test_identitycanonical_20261105" &&
        url.username === "backend_test" &&
        !url.password,
      "refusing_unapproved_pilot_fixture",
    );
  const fixture = await openResearchFixture(raw, prefixLength);
  const close = async () => {
    try {
      await closeDb();
    } finally {
      await fixture.close();
    }
  };
  try {
    url.searchParams.set(
      "options",
      `-c search_path=${fixture.namespace},public`,
    );
    url.searchParams.set("application_name", fixture.namespace);
    vi.stubEnv("DATABASE_URL", url.toString());
    vi.stubEnv("DATABASE_URL_UNPOOLED", undefined);
    const [session] = await getDb().execute(
      sql`SELECT current_schema() AS namespace,current_setting('application_name') AS app`,
    );
    assert.equal(session.namespace, fixture.namespace);
    assert.equal(session.app, fixture.namespace);
    return { ...fixture, close };
  } catch (error) {
    await close();
    throw error;
  }
}
export type PilotCapacityFixture = Awaited<
  ReturnType<typeof openPilotCapacityFixture>
>;
