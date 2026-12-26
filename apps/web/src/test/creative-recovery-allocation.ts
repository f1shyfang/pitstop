import assert from "node:assert/strict";
import { isIPv4 } from "node:net";
import type postgres from "postgres";
import { nativeAllocationForUrl } from "./native-database-allocation";

/** Dedicated disposable database only. Never opt in through the default test
 * URL or redirect a request for either retained historical fixture. */
export function creativeRecoveryAllocation() {
  const url = process.env.CREATIVE_RECOVERY_TEST_DATABASE_URL;
  const address = process.env.CREATIVE_RECOVERY_TEST_SERVER_ADDRESS;
  const postmasterStart = process.env.CREATIVE_RECOVERY_TEST_POSTMASTER_START;
  if (
    url === undefined &&
    address === undefined &&
    postmasterStart === undefined &&
    process.env.CREATIVE_RECOVERY_NATIVE_REQUIRED === undefined
  )
    return;
  assert(
    url &&
      address &&
      isIPv4(address) &&
      postmasterStart &&
      Number.isFinite(Date.parse(postmasterStart)),
    "Incomplete Creative recovery allocation",
  );
  assert(
    !Object.keys(process.env).some(
      (key) =>
        key.startsWith("SLOWLANE_TEST_CREATIVE_C2_") ||
        key.startsWith("CREATIVE_PROVENANCE_TEST_"),
    ),
    "Conflicting historical Creative target",
  );
  const allocation = nativeAllocationForUrl(url);
  assert(
    allocation &&
      /^test_creative_recovery_[a-z0-9_]+$/.test(allocation.database),
    "Creative recovery requires a dedicated loopback allocation",
  );
  const target = {
    database: allocation.database,
    oid: allocation.oid,
    owner: allocation.role,
    currentUser: allocation.role,
    sessionUser: allocation.role,
    serverVersionNum: Number(allocation.version),
    serverAddress: `${address}/32`,
    serverPort: 5432,
    postmasterStart,
  };
  return {
    url,
    target,
    async verify(client: ReturnType<typeof postgres>) {
      const [identity] = await client.unsafe(`
        SELECT current_setting('data_directory') AS directory, current_database() AS database,
          oid::text AS oid, pg_get_userbyid(datdba) AS owner,
          current_user AS "currentUser", session_user AS "sessionUser",
          current_setting('server_version_num')::int AS "serverVersionNum",
          inet_server_addr()::text AS "serverAddress", inet_server_port() AS "serverPort",
          pg_postmaster_start_time()::text AS "postmasterStart"
        FROM pg_database WHERE datname=current_database()`);
      assert.deepEqual(
        { ...identity },
        { ...target, directory: allocation.directory },
        "Connected database differs from the allocated Creative recovery target",
      );
    },
  };
}
