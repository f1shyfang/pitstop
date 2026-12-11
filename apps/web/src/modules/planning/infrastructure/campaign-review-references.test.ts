import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import { setupPgliteTestPool } from "@/test/pglite-pool";
import type { BriefSnapshot } from "../domain/model";

const databases = setupPgliteTestPool();

const publishingFixture = vi.hoisted(() => ({
  items: [] as Array<{
    id: string;
    connected: boolean;
    usable: boolean;
    version: string;
  }>,
}));

vi.mock("server-only", () => ({}));
// This SQL reference fixture supplies an already-authorized Identity scope;
// canonical Identity/guard coverage belongs to the native vertical suite.
vi.mock("@/lib/auth/workspace", () => ({
  requireWorkspaceInTransaction: async (
    _tx: unknown,
    actor: Actor,
    workspaceId: string,
  ) => ({ actor, workspaceId, role: "owner" }),
}));
vi.mock("@/modules/publishing/composition", () => ({
  listPlanningOrganicAccountsInTransaction: async () => ({
    available: true,
    items: publishingFixture.items,
  }),
}));

const workspaceId = "10000000-0000-4000-8000-000000000001";
const foreignWorkspaceId = "10000000-0000-4000-8000-000000000002";
const actorId = "20000000-0000-4000-8000-000000000001";
const campaignId = "30000000-0000-4000-8000-000000000001";
const audienceId = "40000000-0000-4000-8000-000000000001";
const foreignAudienceId = "40000000-0000-4000-8000-000000000002";
const accountId = "50000000-0000-4000-8000-000000000001";
const angleIds = Array.from(
  { length: 5 },
  (_, index) => `60000000-0000-4000-8000-00000000000${index + 1}`,
);
const actor = { userId: actorId } as Actor;

async function fixture(
  options: {
    state?: string;
    audience?: "active" | "archived" | "missing" | "foreign";
    archivedAngle?: number;
    foreignAngle?: number;
    accountConnected?: boolean;
    accountUsable?: boolean;
    accountVersion?: string;
    storedAccountVersion?: string;
  } = {},
) {
  const database = await databases.acquire();
  await database.exec(`
    CREATE TABLE planning_campaigns(
      id uuid NOT NULL, workspace_id uuid NOT NULL, version integer NOT NULL, research_epoch integer NOT NULL DEFAULT 0,
      state text NOT NULL, audience_id uuid, objective_text text, objective_version integer,
      audience_snapshot jsonb, channel text, format text, pace text, spoken_captions boolean,
      current_step integer NOT NULL DEFAULT 1, review_brief_id uuid, archived_at timestamptz,
      PRIMARY KEY(id,workspace_id)
    );
    CREATE TABLE planning_campaign_research_uses(workspace_id uuid,campaign_id uuid,version integer,is_current boolean,opportunity_id uuid,opportunity_version integer,insight_id uuid,insight_version integer,audience_id uuid,audience_version integer,state text);
    CREATE TABLE planning_campaign_research_review_bindings(workspace_id uuid,brief_id uuid,campaign_id uuid,selected_use_version integer,research_epoch integer);
    CREATE TABLE planning_campaign_angles(workspace_id uuid,campaign_id uuid,angle_id uuid,position integer);
    CREATE TABLE planning_campaign_accounts(workspace_id uuid,campaign_id uuid,kind text,account_id uuid,source_version text);
    CREATE TABLE planning_angles(id uuid,workspace_id uuid,audience_id uuid,name text,description text,provenance text,archived_at timestamptz);
    CREATE TABLE planning_briefs(id uuid,workspace_id uuid,campaign_id uuid,revision integer,source_campaign_version integer,schema_version integer,snapshot jsonb,brand_snapshot jsonb,brand_snapshot_hash text,brand_knowledge_revision integer,created_at timestamptz DEFAULT now());
    CREATE TABLE intelligence_workspace_state(workspace_id uuid PRIMARY KEY,audience_set_version integer NOT NULL DEFAULT 1);
    CREATE TABLE intelligence_audiences(workspace_id uuid,id uuid,name text,description text,position integer,version integer,archived_at timestamptz);
  `);
  const audienceKind = options.audience ?? "active";
  if (audienceKind === "active" || audienceKind === "archived") {
    await database.query(
      `INSERT INTO intelligence_audiences(workspace_id,id,name,description,position,version,archived_at)
       VALUES($1,$2,'Local founders','',0,4,$3)`,
      [
        workspaceId,
        audienceId,
        audienceKind === "archived" ? new Date() : null,
      ],
    );
  } else if (audienceKind === "foreign") {
    await database.query(
      `INSERT INTO intelligence_audiences(workspace_id,id,name,description,position,version)
       VALUES($1,$2,'Other workspace audience','',0,9)`,
      [foreignWorkspaceId, foreignAudienceId],
    );
  }
  const selectedAudience =
    audienceKind === "foreign" ? foreignAudienceId : audienceId;
  await database.query(
    `INSERT INTO planning_campaigns(id,workspace_id,version,state,audience_id,objective_text,objective_version,channel,format,pace,spoken_captions)
     VALUES($1,$2,3,$3,$4,'Grow local awareness',1,'organic','video','daily',false)`,
    [campaignId, workspaceId, options.state ?? "draft", selectedAudience],
  );
  for (const [position, id] of angleIds.entries()) {
    await database.query(
      `INSERT INTO planning_angles(id,workspace_id,audience_id,name,description,provenance,archived_at)
       VALUES($1,$2,$3,$4,$5,'manual',$6)`,
      [
        id,
        options.foreignAngle === position ? foreignWorkspaceId : workspaceId,
        selectedAudience,
        `Angle ${position + 1}`,
        `Description ${position + 1}`,
        options.archivedAngle === position ? new Date() : null,
      ],
    );
    await database.query(
      "INSERT INTO planning_campaign_angles(workspace_id,campaign_id,angle_id,position) VALUES($1,$2,$3,$4)",
      [workspaceId, campaignId, id, position],
    );
  }
  const accountVersion =
    options.storedAccountVersion ?? options.accountVersion ?? "fingerprint-1";
  const liveAccountVersion = options.accountVersion ?? "fingerprint-1";
  await database.query(
    `INSERT INTO planning_campaign_accounts(workspace_id,campaign_id,kind,account_id,source_version)
     VALUES($1,$2,'organic',$3,$4)`,
    [workspaceId, campaignId, accountId, accountVersion],
  );
  publishingFixture.items = [
    {
      id: accountId,
      connected: options.accountConnected ?? true,
      usable: options.accountUsable ?? true,
      version: liveAccountVersion,
    },
  ];

  return {
    database,
    async run<T>(work: (tx: AppTx) => Promise<T>) {
      // Small AppTx-shaped bridge: it executes Drizzle SQL against one open
      // PGlite transaction, so all production adapter reads share that scope.
      await database.exec("BEGIN");
      const tx = {
        async execute(statement: SQL) {
          const query = new PgDialect().sqlToQuery(statement);
          const result = await database.query(query.sql, [...query.params]);
          return { rows: result.rows };
        },
      };
      try {
        const result = await work(tx as unknown as AppTx);
        await database.exec("COMMIT");
        return result;
      } catch (error) {
        await database.exec("ROLLBACK");
        throw error;
      }
    },
    async close() {
      databases.release(database);
    },
  };
}

async function references() {
  const { createPlanningReviewReferences } = await import(
    "./campaign-review-references"
  );
  return createPlanningReviewReferences(actor);
}

afterEach(() => {
  publishingFixture.items = [];
});

describe("Planning production review references with PGlite planning and Intelligence SQL", () => {
  it("creates a review snapshot from workspace-scoped active audience, selected angles, and current organic account", async () => {
    const f = await fixture();
    try {
      const result = await f.run((tx) =>
        references().then((port) =>
          port.createVerifiedSnapshot(tx, { workspaceId, actorId }, campaignId),
        ),
      );
      expect(result).toMatchObject({
        schemaVersion: 1,
        objective: { text: "Grow local awareness", version: 1 },
        audience: { id: audienceId, label: "Local founders", version: 4 },
        angles: angleIds.map((id, index) => ({
          id,
          name: `Angle ${index + 1}`,
          description: `Description ${index + 1}`,
          provenance: "manual",
        })),
        accounts: [
          { kind: "organic", id: accountId, sourceVersion: "fingerprint-1" },
        ],
        channel: "organic",
      });
    } finally {
      await f.close();
    }
  });

  it.each(["archived", "missing", "foreign"] as const)(
    "rejects a %s audience through the real active-audience lookup",
    async (audience) => {
      const f = await fixture({ audience });
      try {
        await expect(
          f.run((tx) =>
            references().then((port) =>
              port.createVerifiedSnapshot(
                tx,
                { workspaceId, actorId },
                campaignId,
              ),
            ),
          ),
        ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      } finally {
        await f.close();
      }
    },
  );

  it("rejects an archived selected angle and an unavailable selected account", async () => {
    const archived = await fixture({ archivedAngle: 2 });
    try {
      await expect(
        archived.run((tx) =>
          references().then((port) =>
            port.createVerifiedSnapshot(
              tx,
              { workspaceId, actorId },
              campaignId,
            ),
          ),
        ),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    } finally {
      await archived.close();
    }
    const disabled = await fixture({
      accountConnected: false,
      accountUsable: false,
    });
    try {
      await expect(
        disabled.run((tx) =>
          references().then((port) =>
            port.createVerifiedSnapshot(
              tx,
              { workspaceId, actorId },
              campaignId,
            ),
          ),
        ),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    } finally {
      await disabled.close();
    }
  });

  it("does not accept a selected angle owned by another workspace", async () => {
    const f = await fixture({ foreignAngle: 1 });
    try {
      await expect(
        f.run((tx) =>
          references().then((port) =>
            port.createVerifiedSnapshot(
              tx,
              { workspaceId, actorId },
              campaignId,
            ),
          ),
        ),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    } finally {
      await f.close();
    }
  });

  it("detects account fingerprint changes and refuses paid dependencies", async () => {
    const changed = await fixture({
      storedAccountVersion: "old-fingerprint",
      accountVersion: "new-fingerprint",
    });
    try {
      await expect(
        changed.run((tx) =>
          references().then((port) =>
            port.createVerifiedSnapshot(
              tx,
              { workspaceId, actorId },
              campaignId,
            ),
          ),
        ),
      ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    } finally {
      await changed.close();
    }
    const paid = await fixture();
    try {
      await paid.database.query(
        "UPDATE planning_campaigns SET channel='paid' WHERE id=$1",
        [campaignId],
      );
      await expect(
        paid.run((tx) =>
          references().then((port) =>
            port.createVerifiedSnapshot(
              tx,
              { workspaceId, actorId },
              campaignId,
            ),
          ),
        ),
      ).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
    } finally {
      await paid.close();
    }
  });

  it("allows approval only while the immutable stored brief still matches live references", async () => {
    const f = await fixture({ state: "review" });
    const briefId = "70000000-0000-4000-8000-000000000001";
    try {
      const port = await references();
      const snapshot = await f.run((tx) =>
        port.createVerifiedSnapshot(tx, { workspaceId, actorId }, campaignId),
      );
      await f.database.query(
        "UPDATE planning_campaigns SET review_brief_id=$1 WHERE id=$2",
        [briefId, campaignId],
      );
      await f.database.query(
        "INSERT INTO planning_briefs(id,workspace_id,campaign_id,revision,source_campaign_version,schema_version,snapshot) VALUES($1,$2,$3,1,3,1,$4::jsonb)",
        [briefId, workspaceId, campaignId, JSON.stringify(snapshot)],
      );
      await f.run(async (tx) => {
        const draft = await port.prepareResearchReview(
          tx,
          { workspaceId, actorId },
          campaignId,
        );
        await port.persistResearchReview(
          tx,
          { workspaceId, actorId },
          campaignId,
          briefId,
          draft,
        );
      });
      await expect(
        f.run((tx) =>
          port.verifyApproval(
            tx,
            { workspaceId, actorId },
            campaignId,
            briefId,
          ),
        ),
      ).resolves.toBe("allowed");
      if (!snapshot) throw new Error("Expected a verified snapshot");
      const altered = {
        ...snapshot,
        objective: { text: "Changed immutable brief", version: 1 },
      } as BriefSnapshot;
      await f.database.query(
        "UPDATE planning_briefs SET snapshot=$1::jsonb WHERE id=$2",
        [JSON.stringify(altered), briefId],
      );
      await expect(
        f.run((tx) =>
          port.verifyApproval(
            tx,
            { workspaceId, actorId },
            campaignId,
            briefId,
          ),
        ),
      ).resolves.toBe("denied");
    } finally {
      await f.close();
    }
  });

  it("checks that the supplied actor matches the review scope", async () => {
    const f = await fixture();
    try {
      await expect(
        f.run((tx) =>
          references().then((port) =>
            port.createVerifiedSnapshot(
              tx,
              { workspaceId, actorId: foreignWorkspaceId },
              campaignId,
            ),
          ),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      await f.close();
    }
  });
});
