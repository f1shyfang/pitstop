import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import {
  assertNativeDatabaseIdentity,
  nativeAllocationForUrl,
} from "@/test/native-database-allocation";
import { copyParityRoutinePrerequisites } from "./schema-parity-routine-prerequisites";

const canonicalUrl = process.env.SCHEMA_PARITY_CANONICAL_DATABASE_URL;
const modelUrl = process.env.SCHEMA_PARITY_MODEL_DATABASE_URL;
describe.skipIf(!canonicalUrl || !modelUrl)(
  "closed native routine prerequisite materialization",
  () => {
    it("copies exact canonical definitions and rejects an unknown expression dependency without copying it", async () => {
      assert(canonicalUrl && modelUrl && canonicalUrl !== modelUrl);
      const canonicalAllocation = nativeAllocationForUrl(canonicalUrl),
        modelAllocation = nativeAllocationForUrl(modelUrl);
      assert(canonicalAllocation && modelAllocation);
      const canonical = postgres(canonicalUrl, {
        max: 1,
        prepare: false,
        connection: { default_transaction_read_only: true },
      });
      const model = postgres(modelUrl, {
        max: 1,
        prepare: false,
        onnotice: () => {},
      });
      const target = `parity_model_${randomUUID().replaceAll("-", "")}`,
        source = `parity_prefix_${randomUUID().replaceAll("-", "")}`;
      let targetCreated = false,
        sourceCreated = false;
      try {
        for (const [client, allocation] of [
          [canonical, canonicalAllocation],
          [model, modelAllocation],
        ] as const) {
          const [identity] =
            await client`SELECT current_setting('data_directory') AS directory,current_setting('server_version_num') AS version,current_database() AS database,current_user AS role,host(inet_server_addr()) AS address,inet_server_port() AS port,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`;
          assertNativeDatabaseIdentity(
            allocation,
            identity as typeof allocation,
          );
        }
        await model.unsafe(`CREATE SCHEMA "${target}"`);
        targetCreated = true;
        await model.unsafe(`SET search_path TO "${target}",public`);
        const receipts = await copyParityRoutinePrerequisites(
          canonical,
          "public",
          model,
          target,
        );
        expect(receipts.length).toBeGreaterThan(0);
        for (const receipt of receipts) {
          expect(receipt.sha256).toMatch(/^[0-9a-f]{64}$/u);
          expect(receipt.bodySha256).toMatch(/^[0-9a-f]{64}$/u);
        }
        await model.unsafe(`CREATE SCHEMA "${source}"`);
        sourceCreated = true;
        await model.unsafe(
          `CREATE FUNCTION "${source}".unhandled_check(value integer) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT value > 0 $$`,
        );
        await model.unsafe(
          `CREATE TABLE "${source}".sample(value integer CHECK("${source}".unhandled_check(value)))`,
        );
        await expect(
          copyParityRoutinePrerequisites(model, source, model, target),
        ).rejects.toThrow("unhandled expression routine");
        await model.unsafe(`DROP TABLE "${source}".sample`);
        await model.unsafe(
          `CREATE FUNCTION "${source}".unhandled_operator(left_value integer,right_value integer) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT left_value > right_value $$`,
        );
        await model.unsafe(
          `CREATE OPERATOR "${source}".#># (LEFTARG=integer,RIGHTARG=integer,FUNCTION="${source}".unhandled_operator)`,
        );
        await model.unsafe(
          `CREATE TABLE "${source}".sample(value integer CHECK(value OPERATOR("${source}".#>#) 0))`,
        );
        await expect(
          copyParityRoutinePrerequisites(model, source, model, target),
        ).rejects.toThrow("unhandled expression routine");
        const [copied] =
          await model`SELECT count(*)::int AS count FROM pg_proc WHERE pronamespace=${target}::regnamespace AND proname='unhandled_check'`;
        expect(copied.count).toBe(0);
      } finally {
        if (sourceCreated)
          await model.unsafe(`DROP SCHEMA "${source}" CASCADE`);
        if (targetCreated)
          await model.unsafe(`DROP SCHEMA "${target}" CASCADE`);
        await Promise.all([canonical.end(), model.end()]);
      }
    });
  },
);
