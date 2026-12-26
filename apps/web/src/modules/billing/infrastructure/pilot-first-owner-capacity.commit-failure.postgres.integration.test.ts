import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { type AppTx, getDb } from "@/lib/db";
import { enrollWorkspaceOwnerInFreePilot } from "@/modules/identity/infrastructure/pilot-enrollment";
import {
  capacityUrl,
  openPilotCapacityFixture,
  type PilotCapacityFixture,
} from "./pilot-capacity-native.test-fixture";
import { installPilotPolicyInTransaction } from "./pilot-repository";

const actorState = vi.hoisted(() => ({
  userId: "",
  clerkUserId: "pilot-commit-failure",
  sessionId: "pilot-commit-failure-session",
}));
vi.mock("@/lib/auth/actor", () => ({ requireActor: async () => actorState }));

const databaseUrl =
  capacityUrl ?? process.env.PILOT_INTELLIGENCE_OWNER_FAULT_TEST_DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;
suite("native Intelligence FirstOwner deferred COMMIT failure", () => {
  let schema: string;
  const ownerId = randomUUID();
  const workspaceId = randomUUID();
  let fixture: PilotCapacityFixture | undefined;
  let admin: ReturnType<typeof postgres>;
  let postCompetitors: typeof import("@/app/api/intelligence/workspaces/[workspaceId]/competitors/route").POST;

  beforeAll(async () => {
    if (!databaseUrl)
      throw new Error(
        "PILOT_INTELLIGENCE_OWNER_FAULT_TEST_DATABASE_URL_required",
      );
    fixture = await openPilotCapacityFixture(databaseUrl);
    schema = fixture.namespace;
    admin = fixture.client;
    vi.stubEnv("APP_ORIGIN", "https://local.test");
    vi.stubEnv(
      "INTELLIGENCE_IDEMPOTENCY_HMAC_KEY",
      "native-failure-hmac-key-with-at-least-32-bytes",
    );

    const db = getDb();
    await admin`INSERT INTO users(id,clerk_user_id) VALUES(${ownerId},${`pilot-commit-failure-${ownerId}`})`;
    await admin.begin(async (tx) => {
      await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Deferred commit failure',${ownerId})`;
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${ownerId})`;
    });
    await db.transaction((tx) =>
      installPilotPolicyInTransaction(tx as unknown as AppTx),
    );
    actorState.userId = ownerId;
    const enrolled = await enrollWorkspaceOwnerInFreePilot(
      actorState as Actor,
      workspaceId,
      randomUUID(),
    );
    expect(
      enrolled.meters["intelligence.competitors"].mutationBindingReady,
    ).toBe(true);
    await admin.unsafe(`
      CREATE FUNCTION "${schema}".reject_deferred_owner_binding() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.request_key='deferred-commit-failure-key-0001' THEN
          RAISE EXCEPTION 'injected deferred commit failure' USING ERRCODE='23514';
        END IF;
        RETURN NEW;
      END; $$;
      CREATE CONSTRAINT TRIGGER pilot_owner_commit_failure AFTER INSERT ON "${schema}".billing_pilot_capacity_request_bindings
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "${schema}".reject_deferred_owner_binding();
    `);
    await admin.unsafe(`
      CREATE FUNCTION "${schema}".reject_blocked_request_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action='billing.pilot.request_blocked' AND NEW.metadata->>'reason'='scrubbed' THEN
          RAISE EXCEPTION 'injected blocked audit failure' USING ERRCODE='23514';
        END IF;
        RETURN NEW;
      END; $$;
      CREATE TRIGGER pilot_owner_blocked_audit_failure BEFORE INSERT ON "${schema}".identity_audit_events
      FOR EACH ROW EXECUTE FUNCTION "${schema}".reject_blocked_request_audit();
    `);
    await admin.unsafe(`
      CREATE TABLE "${schema}".pilot_owner_fault_switch(stage text);
      INSERT INTO "${schema}".pilot_owner_fault_switch(stage) VALUES(NULL);
      CREATE FUNCTION "${schema}".reject_owner_capacity_stage() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (SELECT stage FROM pilot_owner_fault_switch LIMIT 1)=TG_ARGV[0] THEN
          RAISE EXCEPTION 'injected FirstOwner failure at %',TG_ARGV[0] USING ERRCODE='23514';
        END IF;
        RETURN NEW;
      END; $$;
      CREATE FUNCTION "${schema}".distort_owner_capacity_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (SELECT stage FROM pilot_owner_fault_switch LIMIT 1)='evidence_reload' THEN
          UPDATE intelligence_mutation_receipts SET input_digest=repeat('b',64)
          WHERE workspace_id=NEW.workspace_id AND actor_id=NEW.actor_id AND operation=NEW.operation AND key=NEW.key;
        END IF;
        RETURN NEW;
      END; $$;
      CREATE TRIGGER pilot_owner_fail_resource BEFORE INSERT ON "${schema}".intelligence_competitors
      FOR EACH ROW EXECUTE FUNCTION "${schema}".reject_owner_capacity_stage('resource_insert');
      CREATE TRIGGER pilot_owner_fail_audit BEFORE INSERT ON "${schema}".identity_audit_events
      FOR EACH ROW EXECUTE FUNCTION "${schema}".reject_owner_capacity_stage('audit_insert');
      CREATE TRIGGER pilot_owner_fail_receipt BEFORE INSERT ON "${schema}".intelligence_mutation_receipts
      FOR EACH ROW EXECUTE FUNCTION "${schema}".reject_owner_capacity_stage('receipt_insert');
      CREATE TRIGGER pilot_owner_distort_receipt AFTER INSERT ON "${schema}".intelligence_mutation_receipts
      FOR EACH ROW EXECUTE FUNCTION "${schema}".distort_owner_capacity_receipt();
      CREATE TRIGGER pilot_owner_fail_effect BEFORE INSERT ON "${schema}".billing_pilot_capacity_effects
      FOR EACH ROW EXECUTE FUNCTION "${schema}".reject_owner_capacity_stage('effect_insert');
      CREATE TRIGGER pilot_owner_fail_binding BEFORE INSERT ON "${schema}".billing_pilot_capacity_request_bindings
      FOR EACH ROW EXECUTE FUNCTION "${schema}".reject_owner_capacity_stage('binding_insert');
      CREATE TRIGGER pilot_owner_fail_generation BEFORE UPDATE ON "${schema}".billing_pilot_allocation_generations
      FOR EACH ROW WHEN (NEW.state='used' AND OLD.state IS DISTINCT FROM NEW.state)
      EXECUTE FUNCTION "${schema}".reject_owner_capacity_stage('generation_commit');
      CREATE TRIGGER pilot_owner_fail_usage BEFORE UPDATE ON "${schema}".billing_pilot_usage
      FOR EACH ROW WHEN (NEW.used>OLD.used)
      EXECUTE FUNCTION "${schema}".reject_owner_capacity_stage('usage_commit');
    `);
    postCompetitors = (
      await import(
        "@/app/api/intelligence/workspaces/[workspaceId]/competitors/route"
      )
    ).POST;
  }, 60000);

  afterAll(async () => {
    await fixture?.close();
    vi.unstubAllEnvs();
  }, 30000);

  it("does not turn callback success into a denial or keep any writes when deferred COMMIT fails", async () => {
    const key = "deferred-commit-failure-key-0001";
    const response = await postCompetitors(
      new Request(
        `https://local.test/api/intelligence/workspaces/${workspaceId}/competitors`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": key,
          },
          body: JSON.stringify({ name: "Must rollback at deferred commit" }),
        },
      ),
      { params: Promise.resolve({ workspaceId }) },
    );
    expect(response.status, await response.clone().text()).toBe(500);
    const [state] = await admin`
      SELECT
        (SELECT count(*)::int FROM intelligence_competitors WHERE workspace_id=${workspaceId}) AS competitors,
        (SELECT count(*)::int FROM intelligence_mutation_receipts WHERE workspace_id=${workspaceId} AND key=${key}) AS receipts,
        (SELECT count(*)::int FROM billing_pilot_capacity_request_bindings WHERE workspace_id=${workspaceId} AND request_key=${key}) AS bindings,
        (SELECT used FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='intelligence.competitors') AS used,
        (SELECT held FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='intelligence.competitors') AS held
    `;
    expect(state).toMatchObject({
      competitors: 0,
      receipts: 0,
      bindings: 0,
      used: "0",
      held: "0",
    });
  });

  it("does not commit a blocked denial when its required tombstone audit insert fails", async () => {
    const key = `failed-blocked-audit-${randomUUID()}`;
    await admin`
      INSERT INTO intelligence_mutation_receipts(workspace_id,actor_id,operation,key,input_digest,state,result,expires_at)
      VALUES(${workspaceId},${ownerId},'competitor.create',${key},NULL,'scrubbed',NULL,now()-interval '1 day')
    `;
    const response = await postCompetitors(
      new Request(
        `https://local.test/api/intelligence/workspaces/${workspaceId}/competitors`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": key,
          },
          body: JSON.stringify({ name: "Failed blocked audit must roll back" }),
        },
      ),
      { params: Promise.resolve({ workspaceId }) },
    );
    expect(response.status, await response.clone().text()).toBe(500);
    const [state] = await admin`
      SELECT
        (SELECT count(*)::int FROM billing_pilot_capacity_request_bindings WHERE workspace_id=${workspaceId} AND request_key=${key}) AS bindings,
        (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${workspaceId} AND action='billing.pilot.request_blocked' AND target_id=(SELECT id::text FROM billing_pilot_capacity_request_bindings WHERE workspace_id=${workspaceId} AND request_key=${key})) AS blocked_audits,
        (SELECT count(*)::int FROM intelligence_mutation_receipts WHERE workspace_id=${workspaceId} AND key=${key} AND state='scrubbed') AS scrubbed_receipts
    `;
    expect(state).toMatchObject({
      bindings: 0,
      blocked_audits: 0,
      scrubbed_receipts: 1,
    });
  });

  it("rolls back all route writes for injected failures at resource, audit, receipt, evidence, effect, map, generation, and usage stages", async () => {
    for (const stage of [
      "resource_insert",
      "audit_insert",
      "receipt_insert",
      "evidence_reload",
      "effect_insert",
      "binding_insert",
      "generation_commit",
      "usage_commit",
    ]) {
      await admin`UPDATE pilot_owner_fault_switch SET stage=${stage}`;
      const key = `rollback-${stage}-${randomUUID()}`;
      const response = await postCompetitors(
        new Request(
          `https://local.test/api/intelligence/workspaces/${workspaceId}/competitors`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: "https://local.test",
              "sec-fetch-site": "same-origin",
              "idempotency-key": key,
            },
            body: JSON.stringify({ name: `Rollback ${stage}` }),
          },
        ),
        { params: Promise.resolve({ workspaceId }) },
      );
      expect(
        response.status,
        `${stage}: ${await response.clone().text()}`,
      ).toBe(stage === "evidence_reload" ? 503 : 500);
      await admin`UPDATE pilot_owner_fault_switch SET stage=NULL`;
      const [state] = await admin`
        SELECT
          (SELECT count(*)::int FROM intelligence_competitors WHERE workspace_id=${workspaceId}) AS competitors,
          (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${workspaceId} AND action='intelligence.competitor.created') AS create_audits,
          (SELECT count(*)::int FROM intelligence_mutation_receipts WHERE workspace_id=${workspaceId} AND operation='competitor.create' AND key=${key}) AS receipts,
          (SELECT count(*)::int FROM billing_pilot_reservations WHERE workspace_id=${workspaceId} AND idempotency_key=${key}) AS reservations,
          (SELECT count(*)::int FROM billing_pilot_capacity_effects WHERE workspace_id=${workspaceId} AND meter='intelligence.competitors' AND request_key=${key}) AS effects,
          (SELECT count(*)::int FROM billing_pilot_capacity_request_bindings WHERE workspace_id=${workspaceId} AND domain_operation='intelligence.competitor.create' AND request_key=${key}) AS bindings,
          (SELECT used FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='intelligence.competitors') AS used,
          (SELECT held FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='intelligence.competitors') AS held
      `;
      expect(state, stage).toMatchObject({
        competitors: 0,
        create_audits: 0,
        receipts: 0,
        reservations: 0,
        effects: 0,
        bindings: 0,
        used: "0",
        held: "0",
      });
    }
  });
});
