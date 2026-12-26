// Separate opt-in from the historical, server-pinned 0009 rehearsals.
// The shared fixture verifies the loopback allocation or disposable CI
// service before creating a random schema and applying the full journal.
export const clockTestUrl = process.env.PERFORMANCE_CLOCK_TEST_DATABASE_URL;

export const clockSetupTimeout = clockTestUrl ? 120_000 : 30_000;

export async function openClockFixture(url: string, legacyUrl?: string) {
  if (legacyUrl !== undefined)
    throw new Error("Choose only one Performance clock test target");
  if (
    url === process.env.DATABASE_URL ||
    url === process.env.DATABASE_URL_UNPOOLED ||
    url === process.env.TEST_DATABASE_URL ||
    url === process.env.TEST_DATABASE_URL_UNPOOLED
  )
    throw new Error("Performance clocks require a dedicated test allocation");
  const { openResearchFixture } = await import(
    "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture"
  );
  return openResearchFixture(url);
}
