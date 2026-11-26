import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withWorkspaceMutationInDb } from "@/lib/auth/workspace";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { PublishingRepository } from "./repository";

const url = process.env.PILOT_CONNECTION_TEST_DATABASE_URL;
const native = url ? describe : describe.skip;
native(
  "legacy account status producer under actual registered19 revision guard",
  () => {
    let h: ResearchFixture;
    beforeAll(async () => {
      if (!url) throw new Error("explicit owned database required");
      h = await openResearchFixture(url, 19);
    }, 120_000);
    afterAll(async () => {
      if (h) await h.close();
    });
    it("advances the numeric account revision through the real repository without disabling its trigger", async () => {
      const f = await h.ownerFixture(),
        id = randomUUID();
      await h.client`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status) VALUES(${id},${f.workspaceId},'youtube',${`legacy-${id}`},'Owned legacy component account','connected')`;
      const changed = await withWorkspaceMutationInDb(
        h.db,
        f.owner.actor,
        f.workspaceId,
        "owner",
        (tx, current) =>
          new PublishingRepository(tx, current.workspaceId).updateAccountStatus(
            id,
            "disabled",
          ),
      );
      expect(changed).toBe(true);
      const [account] =
        await h.client`SELECT revision::text,status FROM publishing_accounts WHERE id=${id}`;
      expect(account).toEqual({ revision: "2", status: "disabled" });
    });
  },
);
