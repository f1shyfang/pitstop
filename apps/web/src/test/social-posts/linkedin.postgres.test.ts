import { expect, it, vi } from "vitest";
import {
  capabilities,
  isolated,
  nativeEnabled,
  tenant,
  workflow,
} from "./retrieval-runtime.postgres.test";

it.runIf(nativeEnabled)(
  "requires the reviewed LinkedIn prompt, then prepares, generates, validates, settles and exports",
  async () => {
    await isolated(false, async (db, transport) => {
      const t = await tenant(db, "linkedin");
      expect((await capabilities(t.workspaceId)).status).toBe(503);
      for (const key of [
        "SOCIAL_GENERATION_MODEL_MANIFEST",
        "SOCIAL_GENERATION_MODEL_EVIDENCE",
      ]) {
        vi.stubEnv(
          key,
          JSON.stringify({
            ...JSON.parse(process.env[key] ?? "{}"),
            version: "v2",
            promptVersion: "social-prompts-v2",
          }),
        );
      }
      // Previous worker health cannot authorize the new fixture manifest.
      expect((await capabilities(t.workspaceId)).status).toBe(503);
      await db`update creative_social_health set model_manifest_version='v2'`;
      expect(await (await capabilities(t.workspaceId)).json()).toEqual({
        available: true,
        modes: ["brand_only"],
      });
      expect(transport).not.toHaveBeenCalled();
      expect(await db`select id from billing_quotes`).toHaveLength(0);
      await workflow(db, t, transport, "brand_only");
      expect(transport).toHaveBeenCalledTimes(5);
      await db`update creative_social_rollouts set brand_only=false`;
      expect((await capabilities(t.workspaceId)).status).toBe(503);
      expect(transport).toHaveBeenCalledTimes(5);
    });
  },
  60000,
);
