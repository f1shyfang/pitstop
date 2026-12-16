import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requireActor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb } from "@/lib/db";
import { erasureSnapshot } from "@/modules/intelligence/infrastructure/erasure-suppression.test-fixture";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { createPlanningCampaignAuditRecorder } from "@/modules/planning/infrastructure/audit-actions";
import { createPlanningSqlConnection } from "@/modules/planning/infrastructure/planning-sql-connection";
import { PlanningPostgresRepository } from "@/modules/planning/infrastructure/postgres-repository";
import { createDefaultPilotOAuthConnections } from "./pilot-oauth-runtime";

const bound = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  clerkUserId: "",
}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb: () => {
    if (!bound.db) throw Error("owned_db_required");
    return bound.db;
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: bound.clerkUserId,
    sessionId: "owned-routing-session",
  }),
}));
const url = process.env.PILOT_CONNECTION_TEST_DATABASE_URL;
if (process.env.PILOT_CONNECTION_NATIVE_REQUIRED === "true" && !url)
  throw Error("explicit_native_URL_required");
const native = url ? describe : describe.skip;
function oauthState(url: string) {
  const state = new URL(url).searchParams.get("state");
  if (!state) throw Error("actual_state_required");
  return state;
}
native(
  "current capacity trigger routing and populated historical proof preservation",
  () => {
    let h: ResearchFixture;
    let unknown = false;
    let calls = 0;
    const subject = `owned-routing-${randomUUID()}`;
    beforeEach(() => {
      vi.stubEnv("APP_ORIGIN", "http://localhost:3107");
      vi.stubEnv("GOOGLE_CLIENT_ID", "controlled-client");
      vi.stubEnv("GOOGLE_CLIENT_SECRET", "controlled-secret");
      vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "routing-v1");
      vi.stubEnv(
        "PUBLISHING_KEYRING_KEYS",
        JSON.stringify({ "routing-v1": randomBytes(32).toString("base64") }),
      );
      vi.stubEnv(
        "INTERNAL_JOB_SCOPES",
        "publishing.jobs.run,intelligence.jobs.run",
      );
      unknown = false;
      calls = 0;
      vi.stubGlobal("fetch", async (input: string | URL | Request) => {
        const u = new URL(
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url,
        );
        calls++;
        if (
          u.origin === "https://oauth2.googleapis.com" &&
          u.pathname === "/token"
        ) {
          if (unknown) throw Error("controlled_submitted_unknown");
          return Response.json({
            access_token: "owned-private-token",
            expires_in: 3600,
            scope:
              "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
          });
        }
        if (
          u.origin === "https://www.googleapis.com" &&
          u.pathname === "/youtube/v3/channels"
        )
          return Response.json({
            items: [
              { id: subject, snippet: { title: "Owned routing channel" } },
            ],
          });
        throw Error(`external_http_forbidden:${u.origin}${u.pathname}`);
      });
    });
    afterEach(async () => {
      bound.db = undefined;
      if (h) await h.close();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }, 30000);
    async function open(prefix?: number) {
      if (!url) throw Error("explicit_URL");
      h = await openResearchFixture(url, prefix);
      bound.db = h.db;
    }
    async function producer() {
      const original = await h.ownerFixture();
      bound.clerkUserId = original.actor.clerkUserId;
      const f = { ...original, actor: await requireActor() };
      const api = createDefaultPilotOAuthConnections();
      const opening = await api.opening(f.actor, f.workspaceId);
      expect(opening.state).toBe("unavailable");
      if (!opening.snapshotSequence)
        throw Error("actual_opening_sequence_required");
      await api.recoverOpening(f.actor, f.workspaceId, {
        operationId: randomUUID(),
        expectedSnapshotSequence: opening.snapshotSequence,
        disclosureVersion: "current-publishing-connections-v1",
      });
      return { f, api };
    }
    async function attach(p: Awaited<ReturnType<typeof producer>>) {
      const started = await p.api.start(p.f.actor, p.f.workspaceId, "youtube", {
        mode: "connect",
        requestKey: randomUUID(),
      });
      await p.api.callback(p.f.actor, "youtube", {
        state: oauthState(started.authorizationUrl),
        code: "controlled-code",
      });
      const choices = await p.api.candidates(
        p.f.actor,
        p.f.workspaceId,
        started.flowId,
      );
      await p.api.select(p.f.actor, p.f.workspaceId, started.flowId, {
        providerSubject: subject,
        expectedFlowRevision: choices.revision,
      });
      const [effect] =
        await h.client`SELECT * FROM billing_pilot_capacity_effects WHERE workspace_id=${p.f.workspaceId} AND meter='publishing.connections'`;
      const [binding] =
        await h.client`SELECT * FROM billing_pilot_capacity_request_bindings WHERE effect_id=${effect.id}`;
      expect(effect).toMatchObject({
        effect: "create",
        domain_operation: "publishing.connection.attach",
        before_state: "held",
        after_state: "used",
      });
      expect(binding.state).toBe("committed");
      return { effect, binding };
    }
    it("uses current canonical producers while forged meter/producer/domain routes and immutable crossdomain changes fail closed", async () => {
      await open();
      const journal = JSON.parse(
        await readFile(
          new URL("../../../../drizzle/meta/_journal.json", import.meta.url),
          "utf8",
        ),
      ) as { entries: { tag: string; when: number }[] };
      expect(journal.entries.map(({ tag }) => tag)).toContain(
        "0048_pilot_capacity_owner_routing",
      );
      const ledger =
        await h.client`SELECT created_at::text AS created_at FROM __drizzle_migrations ORDER BY id`;
      expect(ledger.map(({ created_at }) => created_at)).toEqual(
        journal.entries.map(({ when }) => String(when)),
      );
      const p = await producer();
      const actual = await attach(p);
      expect(calls).toBe(2);
      for (const patch of [
        { producer: "planning" },
        { meter: "planning.campaigns" },
        { domain_operation: "planning.campaign.create" },
        { producer: "advertising" },
        { meter: "advertising.campaigns" },
        { domain_operation: "advertising.campaign.create" },
      ]) {
        await expect(
          h.client`INSERT INTO billing_pilot_capacity_effects SELECT (jsonb_populate_record(NULL::billing_pilot_capacity_effects,to_jsonb(e)||${JSON.stringify({ ...patch, id: randomUUID() })}::jsonb)).* FROM billing_pilot_capacity_effects e WHERE id=${actual.effect.id}`,
        ).rejects.toMatchObject({
          code: "23514",
          message:
            patch.meter === "planning.campaigns"
              ? "Planning capacity evidence locator is invalid"
              : patch.meter === "advertising.campaigns"
                ? "Advertising effect differs from exact original command, allocation and native domain receipt"
                : "Publishing capacity effect lacks exact original producer proof",
        });
      }
      const other = await h.ownerFixture({ includePlanning: true });
      await h.db.transaction(async (tx) => {
        const current = await requireWorkspaceInTransaction(
          tx,
          other.owner.actor,
          other.workspaceId,
          "owner",
        );
        const c = createPlanningSqlConnection((q) => tx.execute(q));
        c.appTx = tx;
        await new PlanningPostgresRepository(
          c,
          createPlanningCampaignAuditRecorder(tx, current),
        ).createCampaign({
          workspaceId: other.workspaceId,
          actorId: other.actor.userId,
          idempotencyKey: randomUUID(),
        });
      });
      const [planning] =
        await h.client`SELECT * FROM billing_pilot_capacity_request_bindings WHERE workspace_id=${other.workspaceId} AND domain_operation='planning.campaign.create'`;
      expect(planning).toBeDefined();
      for (const [id, command] of [
        [actual.binding.id, "planning.campaign.create"],
        [planning.id, "publishing.connection.attach"],
      ]) {
        await expect(
          h.client`UPDATE billing_pilot_capacity_request_bindings SET domain_operation=${command} WHERE id=${id}`,
        ).rejects.toMatchObject({
          code: "55000",
          message:
            "pilot request binding permits only its exact scrub transition",
        });
      }
      expect(
        (
          await h.client`SELECT domain_operation FROM billing_pilot_capacity_request_bindings WHERE id=${actual.binding.id}`
        )[0].domain_operation,
      ).toBe("publishing.connection.attach");
      expect(
        (
          await h.client`SELECT domain_operation FROM billing_pilot_capacity_request_bindings WHERE id=${planning.id}`
        )[0].domain_operation,
      ).toBe("planning.campaign.create");
    }, 120000);
    it("preserves genuine historical captured and unknown OAuth originals through populated34 to35 and rerun", async () => {
      await open(20);
      const p = await producer();
      await attach(p);
      unknown = true;
      const pending = await p.api.start(p.f.actor, p.f.workspaceId, "youtube", {
        mode: "connect",
        requestKey: randomUUID(),
      });
      const callsBeforeUnknown = calls;
      await expect(
        p.api.callback(p.f.actor, "youtube", {
          state: oauthState(pending.authorizationUrl),
          code: "controlled-lost-code",
        }),
      ).rejects.toThrow();
      expect(calls).toBe(callsBeforeUnknown + 1);
      const [unknownFlow] =
        await h.client`SELECT status,pilot_exchange_revision::text,pilot_exchange_fence,pilot_exchange_expires_at,pilot_terminal_result_id FROM publishing_connections_oauth WHERE workspace_id=${p.f.workspaceId} AND id=${pending.flowId}`;
      expect(unknownFlow).toMatchObject({
        status: "exchanging",
        pilot_terminal_result_id: null,
      });
      expect(unknownFlow.pilot_exchange_revision).toBeTruthy();
      expect(unknownFlow.pilot_exchange_fence).toMatch(/^[0-9a-f-]{36}$/);
      expect(unknownFlow.pilot_exchange_expires_at).toBeTruthy();
      const [held] =
        await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${p.f.workspaceId} AND meter='publishing.connections'`;
      expect(held).toMatchObject({ used: "1", held: "1" });
      await h.upgrade(34);
      const before = await erasureSnapshot(h);
      expect(Object.keys(before)).toHaveLength(243);
      const ledger = [
        ...(await h.client`SELECT id,hash,created_at::text AS created_at FROM __drizzle_migrations ORDER BY id`),
      ];
      expect(ledger).toHaveLength(34);
      const migration = await readFile(
        new URL(
          "../../../../drizzle/0048_pilot_capacity_owner_routing.sql",
          import.meta.url,
        ),
        "utf8",
      );
      await h.upgrade(35);
      expect(await erasureSnapshot(h)).toEqual(before);
      const afterLedger = [
        ...(await h.client`SELECT id,hash,created_at::text AS created_at FROM __drizzle_migrations ORDER BY id`),
      ];
      expect(afterLedger).toHaveLength(35);
      expect(afterLedger.slice(0, 34)).toEqual(ledger);
      await h.upgrade(35);
      expect(await erasureSnapshot(h)).toEqual(before);
      expect([
        ...(await h.client`SELECT id,hash,created_at::text AS created_at FROM __drizzle_migrations ORDER BY id`),
      ]).toEqual(afterLedger);
      const directory = process.env.W04_EVIDENCE_DIRECTORY;
      if (directory)
        await writeFile(
          `${directory}/w04-populated34to35.json`,
          `${JSON.stringify(
            {
              historicalProducerPrefix: 20,
              beforePrefix: 34,
              afterPrefix: 35,
              originalUsage: held,
              unknownFlow: pending.flowId,
              migrationSha256: createHash("sha256")
                .update(migration)
                .digest("hex"),
              priorLedger: ledger,
              finalLedger: afterLedger,
              tables: Object.fromEntries(
                Object.entries(before).map(([k, v]) => [
                  k,
                  {
                    count: v.count,
                    sha256: createHash("sha256").update(v.body).digest("hex"),
                  },
                ]),
              ),
            },
            null,
            2,
          )}\n`,
        );
      unknown = false;
      const fresh = await producer();
      await attach(fresh);
    }, 120000);
  },
);
