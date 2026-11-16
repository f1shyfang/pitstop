import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { openResearchFixture } from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";

const url = process.env.PILOT_CONNECTION_TEST_DATABASE_URL,
  draft = process.env.PILOT_PUBLISHING_V2_DRAFT_SQL;
const native = url && draft ? describe : describe.skip;
native(
  "provider-aware publication32 draft syntax only (owned actual-prefix namespace)",
  () => {
    it("applies the full additive draft after the actual registered prefix", async () => {
      if (!url || !draft) throw new Error("explicit_owned_draft_required");
      const h = await openResearchFixture(url, 22);
      try {
        const statements = readFileSync(draft, "utf8")
          .split("--> statement-breakpoint")
          .map((value) => value.trim())
          .filter(Boolean);
        for (let index = 0; index < statements.length; index++)
          try {
            await h.client.unsafe(statements[index] ?? "");
          } catch (cause) {
            throw new Error(`candidate32_statement_${index + 1}`, { cause });
          }
        const [tables] =
          await h.client`SELECT count(*)::int AS n FROM pg_tables WHERE schemaname=current_schema() AND tablename='publishing_tiktok_creator_reviews'`;
        expect(tables?.n).toBe(1);
      } finally {
        await h.close();
      }
    }, 30000);
  },
);
