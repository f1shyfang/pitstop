import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { createCreativeService } from "../application/creative-service";
import type { CreativeTransaction } from "../domain/contracts";
import { appendCreativeAudit } from "./audit";
import { creativeSqlRows, creativeSqlStatement } from "./drizzle-sql-bridge";
import { createPostgresCreativeRepository } from "./postgres-creative-repository";

const url = process.env.PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL;
const native = url ? describe : describe.skip;

native(
  "Custom attachment upgrade preserves genuine preexisting pilot rows",
  () => {
    let h: ResearchFixture | undefined;
    beforeAll(async () => {
      if (!url)
        throw new Error("Explicit allocated research fixture URL required.");
      h = await openResearchFixture(url, 36);
    }, 120000);
    afterAll(async () => {
      await h?.close();
    });

    it("upgrades the real 36-entry database twice without rewriting old draft or held Research evidence", async () => {
      if (!h) throw new Error("Isolated canonical fixture is unavailable.");
      const fixture = h;
      const owner = await fixture.ownerFixture();
      const reserved = await fixture.reserve(owner);
      const service = createCreativeService(createPostgresCreativeRepository());
      const saved = await fixture.db.transaction(async (appTx) => {
        const context = await requireWorkspaceInTransaction(
          appTx,
          owner.owner.actor,
          owner.workspaceId,
          "owner",
        );
        const principal = {
          workspaceId: context.workspaceId,
          actorId: context.actor.userId,
          permissions: new Set([
            "read",
            "write",
            "generate",
            "archive",
          ] as const),
        };
        const tx: CreativeTransaction = {
          appTx,
          workspaceContext: context,
          unsafe: async <T extends Record<string, unknown>>(
            query: string,
            values: readonly unknown[] = [],
          ) =>
            creativeSqlRows<T>(
              await appTx.execute(creativeSqlStatement(query, values)),
            ),
          audit: (event) =>
            appendCreativeAudit(appTx, {
              ...event,
              workspaceId: context.workspaceId,
              actorId: context.actor.userId,
            }),
        };
        const creative = await service.createCreative(tx, principal, {
          title: "Pre-attachment unfinished Custom image",
          formatKey: "custom",
          modeKey: "image",
          origin: { source: "studio" },
        });
        // A real persisted unfinished draft, not fabricated ready media or rights.
        // Upgrade must preserve it and must not invent any source/attachment proof.
        const variant = await service.createVariant(
          tx,
          principal,
          creative.id,
          {
            input: {
              formatKey: "custom",
              modeKey: "image",
              media: [],
              notes: "Source selection is unfinished",
            },
            language: "en",
          },
        );
        return { creative, variant };
      });
      const oldTables = [
        "users",
        "identity_workspaces",
        "identity_memberships",
        "identity_audit_events",
        "billing_pilot_grants",
        "billing_pilot_usage",
        "billing_pilot_reservations",
        "billing_pilot_reservation_lines",
        "billing_pilot_resource_allocations",
        "billing_pilot_allocation_generations",
        "billing_pilot_storage_effects",
        "creative_creatives",
        "creative_variants",
        "creative_scripts",
        "creative_annotation_heads",
        "creative_annotation_revisions",
        "creative_media",
        "creative_jobs",
        "creative_quotes",
        "creative_outbox",
        "intelligence_research_jobs",
        "intelligence_pilot_research_operations",
        "intelligence_research_children",
        "intelligence_research_request_bindings",
      ];
      const snapshot = async () => {
        const result: Record<string, string[]> = {};
        for (const table of oldTables) {
          // Identifiers are this fixed source-owned inventory and the fixture's
          // generated namespace; data never becomes an identifier or SQL text.
          const rows = await fixture.client.unsafe<{ row: string }[]>(
            `SELECT to_jsonb(t)::text AS row FROM "${fixture.namespace}"."${table}" t ORDER BY to_jsonb(t)::text COLLATE "C"`,
          );
          result[table] = rows.map((row) => row.row);
        }
        return result;
      };
      const before = await snapshot();
      expect(before.creative_variants).toHaveLength(1);
      expect(before.intelligence_pilot_research_operations).toHaveLength(1);
      expect(before.billing_pilot_reservations).toHaveLength(1);
      const oldLedger = [
        ...(await fixture.client`SELECT id,hash,created_at::text AS created_at FROM __drizzle_migrations ORDER BY id`),
      ];
      expect(oldLedger).toHaveLength(36);
      expect(
        await fixture.client`SELECT to_regclass(${`${fixture.namespace}.creative_custom_source_attachments`}) AS relation`,
      ).toEqual([{ relation: null }]);

      await fixture.upgrade(37);
      expect(await snapshot()).toEqual(before);
      const appendedLedger = [
        ...(await fixture.client`SELECT id,hash,created_at::text AS created_at FROM __drizzle_migrations ORDER BY id`),
      ];
      expect(appendedLedger).toHaveLength(37);
      expect(appendedLedger.slice(0, 36)).toEqual(oldLedger);
      expect(
        await fixture.client`SELECT id FROM creative_custom_source_attachments`,
      ).toHaveLength(0);
      const [draft] =
        await fixture.client`SELECT lifecycle,submitted_input,result_manifest FROM creative_variants WHERE workspace_id=${owner.workspaceId} AND id=${saved.variant.id}`;
      expect(draft).toEqual({
        lifecycle: "draft",
        submitted_input: null,
        result_manifest: null,
      });
      expect(
        await fixture.client`SELECT id FROM intelligence_research_jobs WHERE workspace_id=${owner.workspaceId} AND id=${reserved.job}`,
      ).toHaveLength(1);
      const triggers = [
        ...(await fixture.client`SELECT t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE c.relnamespace=${fixture.namespace}::regnamespace AND t.tgname IN ('creative_csa_commit_guard','creative_csa_audit_commit_guard','creative_csa_frozen_variant_guard') ORDER BY t.tgname`),
      ];
      expect(triggers.map((row) => row.tgname)).toEqual([
        "creative_csa_audit_commit_guard",
        "creative_csa_commit_guard",
        "creative_csa_frozen_variant_guard",
      ]);
      await fixture.upgrade(37);
      expect(await snapshot()).toEqual(before);
      expect([
        ...(await fixture.client`SELECT id,hash,created_at::text AS created_at FROM __drizzle_migrations ORDER BY id`),
      ]).toEqual(appendedLedger);
      expect(
        await fixture.client`SELECT id FROM creative_custom_source_attachments`,
      ).toHaveLength(0);
    }, 120000);
  },
);
