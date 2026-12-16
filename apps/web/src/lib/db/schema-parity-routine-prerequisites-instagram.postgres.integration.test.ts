import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import {
  assertNativeDatabaseIdentity,
  nativeAllocationForUrl,
} from "@/test/native-database-allocation";
import {
  copyParityRoutinePrerequisites,
  verifyParityRoutinePrerequisites,
} from "./schema-parity-routine-prerequisites";

const url = process.env.SCHEMA_PARITY_MODEL_DATABASE_URL;
if (process.env.SCHEMA_PARITY_NATIVE_REQUIRED === "true" && !url)
  throw Error("explicit_owned_model_database_required");
describe.skipIf(!url)(
  "closed six custom/check plus existing extension native materialization",
  () => {
    it("copies six exact actual captured function bodies and verifies existing pgcrypto without copying any C function", async () => {
      assert(url);
      const allocation = nativeAllocationForUrl(url);
      assert(allocation);
      const source = `parity_prefix_${randomUUID().replaceAll("-", "")}`,
        target = `parity_model_${randomUUID().replaceAll("-", "")}`;
      const writer = postgres(url, {
          max: 1,
          prepare: false,
          onnotice: () => {},
          connection: {
            search_path: `${source},public`,
            statement_timeout: 10000,
            lock_timeout: 1000,
          },
        }),
        model = postgres(url, {
          max: 1,
          prepare: false,
          onnotice: () => {},
          connection: {
            search_path: `${target},public`,
            statement_timeout: 10000,
            lock_timeout: 1000,
          },
        });
      const owned = new Map<string, string>();
      try {
        for (const client of [writer, model]) {
          const [identity] = await client<
            {
              directory: string;
              version: string;
              database: string;
              role: string;
              address: string;
              port: number;
              oid: string;
            }[]
          >`SELECT current_setting('data_directory') AS directory,current_setting('server_version_num') AS version,current_database() AS database,current_user AS role,host(inet_server_addr()) AS address,inet_server_port() AS port,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`;
          assertNativeDatabaseIdentity(allocation, identity);
        }
        for (const namespace of [source, target]) {
          await writer.unsafe(`CREATE SCHEMA "${namespace}"`);
          const [row] =
            await writer`SELECT to_regnamespace(${namespace})::oid::text AS oid`;
          owned.set(namespace, row.oid);
        }
        const capture = JSON.parse(
          readFileSync(
            new URL("./routine-prerequisites.fixture.json", import.meta.url),
            "utf8",
          ),
        );
        const functions = [
          ...capture.expressionDependencies.filter(
            (r: { namespace: string }) => r.namespace !== "public",
          ),
          ...capture.transitiveReceiptHelpers,
        ];
        expect(functions).toHaveLength(6);
        // Synthetic expression surfaces only. Native captured definitions are exact
        // apart from their ONE schema header; no application receipt/lease/Actor rows.
        for (const fn of functions) {
          const prefix = `${fn.namespace}.`;
          assert.equal(fn.definition.split(prefix).length, 2);
          await writer.unsafe(fn.definition.replace(prefix, `"${source}".`));
        }
        await writer.unsafe(
          `CREATE TABLE "${source}".expression_surface(value jsonb,tags text[],code text,CHECK("${source}".publishing_instagram_provider_receipt_shape('container',NULL,value)),CHECK("${source}".publishing_instagram_string_set(tags,64,64)),CHECK("${source}".planning_canonical_jsonb(value) IS NOT NULL),CHECK("${source}".publishing_pilot_terminal_semantics('x','y','z',NULL::uuid,NULL::text) IS NOT NULL),CHECK(encode(public.digest(convert_to(code,'UTF8'),'sha256'),'hex')~'^[a-f0-9]{64}$'))`,
        );
        const [before] =
          await writer`SELECT jsonb_agg(pg_get_functiondef(oid) ORDER BY proname) AS definitions FROM pg_proc WHERE pronamespace=${source}::regnamespace`;
        const receipts = await copyParityRoutinePrerequisites(
          writer,
          source,
          model,
          target,
        );
        expect(receipts).toHaveLength(7);
        expect(receipts.filter((r) => r.language === "c")).toHaveLength(1);
        const [custom] =
          await model`SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace=${target}::regnamespace`;
        expect(custom.n).toBe(6);
        const [copiedC] =
          await model`SELECT count(*)::int AS n FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.pronamespace=${target}::regnamespace AND (p.proname='digest' OR l.lanname='c')`;
        expect(copiedC.n).toBe(0);
        await verifyParityRoutinePrerequisites(writer, source, model, target);
        await model.unsafe(
          `CREATE FUNCTION "${target}".publishing_instagram_id_array(text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT true $$`,
        );
        await expect(
          verifyParityRoutinePrerequisites(writer, source, model, target),
        ).rejects.toThrow("unhandled routine prerequisite");
        await model.unsafe(
          `DROP FUNCTION "${target}".publishing_instagram_id_array(text)`,
        );
        await verifyParityRoutinePrerequisites(writer, source, model, target);
        const [after] =
          await writer`SELECT jsonb_agg(pg_get_functiondef(oid) ORDER BY proname) AS definitions FROM pg_proc WHERE pronamespace=${source}::regnamespace`;
        expect(after).toEqual(before);
        if (process.env.PARITY_ROUTINE_SUCCESSOR_EVIDENCE)
          writeFileSync(
            process.env.PARITY_ROUTINE_SUCCESSOR_EVIDENCE,
            `${JSON.stringify(
              {
                scope:
                  "Native successor helper only on synthetic expression surfaces using six exact captured native function bodies; no application authority/232table acceptance",
                source,
                target,
                customCopied: 6,
                extensionVerifiedNotCopied: 1,
                receipts,
              },
              null,
              2,
            )}\n`,
          );
      } finally {
        for (const [namespace, oid] of [...owned].reverse()) {
          const [actual] =
            await writer`SELECT to_regnamespace(${namespace})::oid::text AS oid`;
          assert.equal(actual.oid, oid);
          await writer.unsafe(`DROP SCHEMA "${namespace}" CASCADE`);
          const [absent] =
            await writer`SELECT to_regnamespace(${namespace}) IS NULL AS absent`;
          assert(absent.absent);
          console.info("PREREQUISITE_SUCCESSOR_CLEANUP", namespace, "absent");
        }
        await Promise.all([
          writer.end({ timeout: 5 }),
          model.end({ timeout: 5 }),
        ]);
      }
    }, 15000);
  },
);
