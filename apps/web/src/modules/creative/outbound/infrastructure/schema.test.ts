import { readFile } from "node:fs/promises";
import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "./schema";

const columns = (table: Parameters<typeof getTableConfig>[0]) =>
  getTableConfig(table).columns.map((column) => column.name);
const foreignKeys = (table: Parameters<typeof getTableConfig>[0]) =>
  getTableConfig(table).foreignKeys.map((key) => ({
    columns: key.reference().columns.map((column) => column.name),
    target: getTableConfig(key.reference().foreignTable).name,
    targetColumns: key.reference().foreignColumns.map((column) => column.name),
    onDelete: key.onDelete,
  }));
describe("outbound candidate schema integrity", () => {
  it("binds contexts to a same-workspace same-prospect immutable revision and drafts to that context", () => {
    expect(foreignKeys(schema.outboundContexts)).toContainEqual({
      columns: ["workspace_id", "prospect_id", "prospect_revision_id"],
      target: "outbound_prospect_revisions",
      targetColumns: ["workspace_id", "prospect_id", "id"],
      onDelete: "cascade",
    });
    expect(foreignKeys(schema.outboundDrafts)).toContainEqual({
      columns: ["workspace_id", "prospect_id", "context_id"],
      target: "outbound_contexts",
      targetColumns: ["workspace_id", "prospect_id", "id"],
      onDelete: "cascade",
    });
  });
  it("binds selection to the exact draft and slot rather than accepting a foreign revision UUID", () => {
    expect(foreignKeys(schema.outboundSelections)).toContainEqual({
      columns: ["workspace_id", "draft_id", "slot", "revision_id"],
      target: "outbound_message_revisions",
      targetColumns: ["workspace_id", "draft_id", "slot", "id"],
      onDelete: "cascade",
    });
    expect(foreignKeys(schema.outboundTextRevisions)).toContainEqual({
      columns: ["workspace_id", "draft_id", "slot", "candidate_id"],
      target: "outbound_candidates",
      targetColumns: ["workspace_id", "draft_id", "slot", "id"],
      onDelete: "cascade",
    });
  });
  it("purges validation, staging and acceptance content at draft/context deletion boundaries", () => {
    for (const table of [
      schema.outboundValidations,
      schema.outboundStaging,
      schema.outboundAcceptances,
    ]) {
      expect(foreignKeys(table)).toContainEqual(
        expect.objectContaining({
          target: "outbound_draft_sets",
          onDelete: "cascade",
        }),
      );
      expect(foreignKeys(table)).toContainEqual(
        expect.objectContaining({
          target: "outbound_contexts",
          onDelete: "cascade",
        }),
      );
    }
    expect(foreignKeys(schema.outboundContextConflicts)).toContainEqual(
      expect.objectContaining({
        target: "outbound_contexts",
        onDelete: "cascade",
      }),
    );
  });
  it("retains only allowlisted content-free operational columns without a deletion-content FK", () => {
    const expected = new Map<
      Parameters<typeof getTableConfig>[0],
      readonly string[]
    >([
      [
        schema.outboundJobs,
        [
          "id",
          "workspace_id",
          "actor_id",
          "created_at",
          "prospect_id",
          "draft_id",
          "request_id",
          "kind",
          "state",
          "cycle",
          "attempt_count",
          "fence",
          "lease_token",
          "lease_until",
          "deadline",
          "available_at",
          "disposition",
        ],
      ],
      [
        schema.outboundObligations,
        [
          "id",
          "workspace_id",
          "actor_id",
          "created_at",
          "request_id",
          "job_id",
          "reservation_id",
          "quote_id",
          "provider_evidence_id",
          "cleanup_updated_at",
          "quoted_amount",
          "policy_version",
          "action",
          "state",
          "disposition",
          "fence",
          "published_at",
        ],
      ],
      [
        schema.outboundBillingCommands,
        [
          "id",
          "workspace_id",
          "actor_id",
          "created_at",
          "obligation_id",
          "action",
          "action_key",
          "state",
          "acknowledged_at",
        ],
      ],
      [
        schema.outboundReceipts,
        [
          "id",
          "workspace_id",
          "actor_id",
          "created_at",
          "operation",
          "request_key",
          "body_digest",
          "resource_id",
          "resource_kind",
        ],
      ],
    ] as const);
    for (const [table, allowlist] of expected) {
      expect(columns(table)).toEqual(allowlist);
      expect(
        foreignKeys(table).some((key) =>
          [
            "outbound_prospects",
            "outbound_contexts",
            "outbound_draft_sets",
          ].includes(key.target),
        ),
      ).toBe(false);
    }
  });
  it("gives every tenant table a composite workspace/id key", () => {
    for (const table of Object.values(schema)) {
      const config = getTableConfig(table);
      expect(
        config.uniqueConstraints.some(
          (key) =>
            key.columns.map((column) => column.name).join(",") ===
            "workspace_id,id",
        ),
        config.name,
      ).toBe(true);
    }
  });
  it("includes SQL-only immutable identity/epoch and mode-slot backstops in the canonical additive migration", async () => {
    const sql = await readFile(
      new URL(
        "../../../../../drizzle/0046_linkedin_outbound.sql",
        import.meta.url,
      ),
      "utf8",
    );
    expect(sql).toContain(
      "CREATE TRIGGER outbound_draft_identity BEFORE UPDATE",
    );
    expect(sql).toContain("NEW.prospect_id IS DISTINCT FROM OLD.prospect_id");
    expect(sql).toContain("NEW.mode IS DISTINCT FROM OLD.mode");
    expect(sql).toContain("NEW.context_epoch <= OLD.context_epoch");
    expect(sql).toContain(
      "CREATE TRIGGER outbound_candidate_mode BEFORE INSERT OR UPDATE",
    );
  });
});
