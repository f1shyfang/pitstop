import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  checkSelection,
  checkUnavailable,
  disabledTarget,
} from "../../../test-harness/social-posts/pilot";
import {
  capabilities,
  isolated,
  nativeEnabled,
  signIn,
  tenant,
} from "./retrieval-runtime.postgres.test";

it.runIf(nativeEnabled)(
  "rehearses X discovery with no rollouts, no fake heartbeat, no social or billing effects",
  async () => {
    await isolated(false, async (db, transport) => {
      const t = await tenant(db, "x", { unconfigured: true });
      const pin = disabledTarget({
        VERIFY_SOCIAL_BROWSER_MODE: "disabled",
        VERIFY_SOCIAL_STAGE_HOST: "test.pitstop.invalid",
        VERIFY_SOCIAL_STAGE_ORIGIN: "https://test.pitstop.invalid",
        VERIFY_SOCIAL_WORKSPACE_ID: t.workspaceId,
        VERIFY_SOCIAL_WORKSPACE_NAME: "Test",
        VERIFY_SOCIAL_ACTOR_ID: t.actorId,
        VERIFY_SOCIAL_BRAND_ID: t.brandId,
        VERIFY_SOCIAL_EVIDENCE_DIR: "/tmp/unused",
        VERIFY_TOOLS_DIR: "/tmp/unused",
      });
      const balances = () =>
        db`select available,reserved,captured from billing_credit_lots where account_id=${t.account}`;
      const query = readFileSync(
        new URL(
          "../../../test-harness/social-posts/disabled-audit.sql",
          import.meta.url,
        ),
        "utf8",
      );
      const snapshot = async () =>
        (
          await db.begin(
            "read only",
            async (tx) =>
              await tx.unsafe(query, [t.workspaceId, t.actorId, t.brandId]),
          )
        )[0];
      const before = await balances();
      const state = await snapshot();
      expect(state).toEqual({
        both_off: true,
        scoped_grants: true,
        x_brand_default: true,
        operations: 0,
        attempts: 0,
        quotes: 0,
        billing_operations: 0,
        allocations: 0,
        ledger_entries: 0,
      });
      for (let i = 0; i < 2; i++) {
        const defaults = await t.command("defaults", "", {}, "GET");
        checkSelection(defaults.selection, pin);
        const res = await capabilities(t.workspaceId);
        checkUnavailable(res.status, await res.json());
        expect(res.headers.get("cache-control")).toBe("private, no-store");
      }
      expect(await snapshot()).toEqual(state);
      await db`update creative_social_permissions set can_write=false,version=version+1 where workspace_id=${t.workspaceId}`;
      expect((await snapshot()).scoped_grants).toBe(false);
      signIn(null);
      expect((await capabilities(t.workspaceId)).status).toBe(401);
      expect(transport).not.toHaveBeenCalled();
      expect(await balances()).toEqual(before);
      for (const table of [
        "creative_social_rollouts",
        "creative_social_health",
        "creative_social_operation_bindings",
        "creative_social_briefs",
        "creative_social_attempt_receipts",
        "billing_quotes",
        "billing_operations",
        "billing_ledger",
      ]) {
        expect(
          await db`select 1 from ${db(table)} limit 1`,
          table,
        ).toHaveLength(0);
      }
    });
  },
  60000,
);
