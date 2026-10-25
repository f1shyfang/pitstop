import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import {
  planningAngles,
  planningAttempts,
  planningBillingSettlementOutbox,
  planningBriefs,
  planningCampaigns,
  planningMessages,
  planningPreferences,
  planningRequests,
  planningThreads,
} from "./schema";

describe("Planning Drizzle and migration parity", () => {
  it("matches sequence/numeric types, critical FKs, size checks, and descending list indexes", async () => {
    const db = new PGlite();
    try {
      const migration = await readFile(
        `${process.cwd()}/drizzle/0005_planning.sql`,
        "utf8",
      );
      await db.exec(migration);

      const tables = [
        planningAngles,
        planningAttempts,
        planningBillingSettlementOutbox,
        planningBriefs,
        planningCampaigns,
        planningMessages,
        planningPreferences,
        planningRequests,
        planningThreads,
      ];
      const drizzleForeignKeys = new Set(
        tables.flatMap((table) =>
          getTableConfig(table).foreignKeys.map((foreignKey) =>
            foreignKey.getName(),
          ),
        ),
      );
      const sqlForeignKeys = await db.query<{ conname: string }>(
        `SELECT conname FROM pg_constraint WHERE contype='f' AND connamespace='public'::regnamespace`,
      );
      const sqlNames = new Set(sqlForeignKeys.rows.map((row) => row.conname));
      for (const name of [
        "planning_campaign_current_brief_fk",
        "planning_angles_request_fk",
        "planning_messages_request_fk",
        "planning_billing_settlement_attempt_fk",
        "planning_billing_settlement_request_fk",
      ]) {
        expect(drizzleForeignKeys.has(name)).toBe(true);
        expect(sqlNames.has(name), `migration missing FK ${name}`).toBe(true);
      }

      const schema = await db.query<{
        table_name: string;
        column_name: string;
        data_type: string;
      }>(
        `SELECT table_name,column_name,data_type FROM information_schema.columns
         WHERE table_schema='public' AND (table_name,column_name) IN
         (('planning_threads','next_sequence'),('planning_messages','sequence'),('planning_request_attempts','billable_units'))`,
      );
      expect(schema.rows).toEqual(
        expect.arrayContaining([
          {
            table_name: "planning_threads",
            column_name: "next_sequence",
            data_type: "bigint",
          },
          {
            table_name: "planning_messages",
            column_name: "sequence",
            data_type: "bigint",
          },
          {
            table_name: "planning_request_attempts",
            column_name: "billable_units",
            data_type: "numeric",
          },
        ]),
      );
      expect(
        getTableConfig(planningThreads)
          .columns.find((column) => column.name === "next_sequence")
          ?.getSQLType(),
      ).toBe("bigint");
      expect(
        getTableConfig(planningMessages)
          .columns.find((column) => column.name === "sequence")
          ?.getSQLType(),
      ).toBe("bigint");
      expect(
        getTableConfig(planningAttempts)
          .columns.find((column) => column.name === "billable_units")
          ?.getSQLType(),
      ).toBe("numeric(18, 6)");
      expect(
        getTableConfig(planningBriefs).checks.map((item) => item.name),
      ).toContain("planning_briefs_source_version_positive");
      expect(
        getTableConfig(planningCampaigns).foreignKeys.map((item) =>
          item.getName(),
        ),
      ).toContain("planning_campaign_current_brief_fk");

      const indexes = await db.query<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND indexname IN
         ('planning_campaigns_workspace_created_idx','planning_threads_workspace_created_idx')`,
      );
      expect(indexes.rows).toHaveLength(2);
      expect(
        indexes.rows.every((row) =>
          /created_at DESC, id DESC/u.test(row.indexdef),
        ),
      ).toBe(true);
      for (const name of [
        "planning_campaign_current_brief_fk",
        "planning_angles_request_fk",
        "planning_briefs_source_version_positive",
        "planning_attempt_validated_output_size",
        "planning_billing_settlement_capture_evidence",
        "planning_billing_settlement_state_check",
        "planning_billing_settlement_action_check",
      ]) {
        const found = await db.query<{ conname: string }>(
          "SELECT conname FROM pg_constraint WHERE conname=$1",
          [name],
        );
        expect(found.rows).toHaveLength(1);
      }
      expect(
        getTableConfig(planningRequests).checks.map((item) => item.name),
      ).toContain("planning_requests_version_positive");
      expect(
        getTableConfig(planningPreferences).checks.map((item) => item.name),
      ).toContain("planning_preferences_version_positive");
    } finally {
      await db.close();
    }
  });
});
