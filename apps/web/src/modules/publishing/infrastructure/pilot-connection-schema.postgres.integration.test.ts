import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { pilotConnectionSemanticsCases } from "../application/pilot-connection-semantics.test-fixture";

const url = process.env.PILOT_CONNECTION_TEST_DATABASE_URL;
const native = url ? describe : describe.skip;

native(
  "registered Publishing connection proof schema on canonical PostgreSQL",
  () => {
    let h: ResearchFixture;
    beforeAll(async () => {
      if (!url)
        throw new Error("explicit isolated connection database required");
      h = await openResearchFixture(url);
    }, 120_000);
    afterAll(async () => {
      if (h) await h.close();
    });

    // Controlled persisted producer/backing facts for schema rejection tests only.
    // These helpers do not implement or establish real route/quota/OAuth acceptance.
    async function heldFlow() {
      const owner = await h.ownerFixture();
      const flowId = randomUUID(),
        connectionId = randomUUID(),
        allocationId = randomUUID(),
        reservationId = randomUUID();
      const [grant] =
        await h.client`SELECT id,policy_hash FROM billing_pilot_grants WHERE workspace_id=${owner.workspaceId}`;
      const intentHash = "e".repeat(64);
      await h.client.begin(async (tx) => {
        await tx`INSERT INTO billing_pilot_reservations(id,grant_id,workspace_id,producer,operation_id,job_or_resource_id,idempotency_key,intent_json,intent_hash,policy_hash) VALUES(${reservationId},${grant.id},${owner.workspaceId},'publishing',${flowId},${connectionId},${flowId},'{}'::jsonb,${intentHash},${grant.policy_hash})`;
        await tx`INSERT INTO billing_pilot_reservation_lines(reservation_id,workspace_id,meter,requested,held) VALUES(${reservationId},${owner.workspaceId},'publishing.connections',1,1)`;
        await tx`INSERT INTO billing_pilot_resource_allocations(id,workspace_id,grant_id,meter,producer,resource_kind,resource_id,current_generation,row_version) VALUES(${allocationId},${owner.workspaceId},${grant.id},'publishing.connections','publishing','publishing_connection',${connectionId},1,1)`;
        await tx`INSERT INTO billing_pilot_allocation_generations(allocation_id,generation,workspace_id,grant_id,meter,backing,reservation_id,birth_operation_id,state,quantity,row_version) VALUES(${allocationId},1,${owner.workspaceId},${grant.id},'publishing.connections','pilot_reservation',${reservationId},${flowId},'held',1,1)`;
        await tx`INSERT INTO publishing_connections_oauth(id,workspace_id,actor_user_id,provider,state_hash,status,reservation_key,expires_at,pilot_protocol,pilot_mode,pilot_operation_id,pilot_grant_id,pilot_allocation_id,pilot_generation,pilot_reservation_id,pilot_policy_hash,pilot_session_hash,pilot_session_key_id,pilot_request_key,pilot_request_digest,pilot_start_response,pilot_start_response_key_id) VALUES(${flowId},${owner.workspaceId},${owner.actor.userId},'youtube',${randomUUID()},'pending',${connectionId},clock_timestamp()+interval '10 minutes','pilot_publishing_connection_v1','connect',${flowId},${grant.id},${allocationId},1,${reservationId},${grant.policy_hash},${"b".repeat(64)},'synthetic-key',${flowId},${"f".repeat(64)},${Buffer.alloc(29)},'synthetic-key')`;
      });
      return {
        ...owner,
        flowId,
        connectionId,
        allocationId,
        reservationId,
        grantId: String(grant.id),
        policyHash: String(grant.policy_hash),
        intentHash,
      };
    }
    type Flow = Awaited<ReturnType<typeof heldFlow>>;

    async function attach(
      f: Flow,
      mutate: (result: Record<string, unknown>) => void = () => {},
    ) {
      const resultId = randomUUID(),
        effectId = randomUUID(),
        accountCredential = randomUUID(),
        candidateCredential = randomUUID(),
        fence = randomUUID();
      await h.client.begin(async (tx) => {
        const lease = new Date(Date.now() + 25_000).toISOString();
        await tx`UPDATE publishing_connections_oauth SET revision=revision+1,status='exchanging',pilot_exchange_revision=revision+1,pilot_exchange_fence=${fence},pilot_exchange_expires_at=${lease},lease_until=${lease} WHERE id=${f.flowId} AND revision=1`;
        await tx`INSERT INTO publishing_credential_vault(id,workspace_id,provider,purpose,subject_ref,key_id,sealed_payload,expires_at,revoked_at) VALUES(${candidateCredential},${f.workspaceId},'youtube','publishing',${`${f.flowId}:candidate`},'synthetic-key',${Buffer.alloc(29)},clock_timestamp()+interval '1 hour',clock_timestamp()),(${accountCredential},${f.workspaceId},'youtube','publishing',${f.connectionId},'synthetic-key',${Buffer.alloc(29)},clock_timestamp()+interval '1 hour',NULL)`;
        const subject = `synthetic-subject-${f.connectionId}`;
        const metadata = [
          {
            providerSubject: subject,
            credentialRef: candidateCredential,
            credentialSubjectRef: `${f.flowId}:candidate`,
          },
        ];
        await tx`UPDATE publishing_connections_oauth SET revision=revision+1,status='selecting',lease_until=NULL,pilot_discovery_hash=${"a".repeat(64)},candidate_metadata=${JSON.stringify(metadata)}::jsonb WHERE id=${f.flowId} AND revision=2`;
        const [existing] =
          await tx`SELECT revision::text,credential_id FROM publishing_accounts WHERE id=${f.connectionId} AND workspace_id=${f.workspaceId}`;
        const kind = existing ? "refresh" : "attach";
        const previousRevision = existing ? String(existing.revision) : null;
        const accountRevision = existing
          ? String(BigInt(String(existing.revision)) + BigInt(1))
          : "1";
        if (existing) {
          await tx`UPDATE publishing_credential_vault SET revoked_at=clock_timestamp(),revision=revision+1 WHERE id=${existing.credential_id}`;
          await tx`UPDATE publishing_accounts SET revision=revision+1,credential_id=${accountCredential} WHERE id=${f.connectionId} AND revision=${previousRevision}`;
        } else {
          await tx`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status,credential_id) VALUES(${f.connectionId},${f.workspaceId},'youtube',${subject},'Synthetic proof account','connected',${accountCredential})`;
        }
        const [audit] =
          await tx`INSERT INTO identity_audit_events(workspace_id,actor_user_id,actor_kind,action,target_type,target_id,metadata) VALUES(${f.workspaceId},${f.actor.userId},'user','publishing.connection.changed','account',${f.connectionId},' {"state":"connected"}'::jsonb) RETURNING id`;
        const result: Record<string, unknown> = {
          id: resultId,
          workspace_id: f.workspaceId,
          operation_id: f.flowId,
          connection_id: f.connectionId,
          flow_id: f.flowId,
          grant_id: f.grantId,
          allocation_id: f.allocationId,
          generation: 1,
          reservation_id: f.reservationId,
          actor_id: f.actor.userId,
          authority: "owner",
          session_hash: "b".repeat(64),
          kind,
          reason: existing ? "refreshed" : "connected",
          source_flow_revision: 3,
          flow_revision: 4,
          source_flow_status: "selecting",
          exchange_fence: fence,
          provider_outcome_hash: "a".repeat(64),
          previous_account_revision: previousRevision,
          account_revision: accountRevision,
          credential_id: accountCredential,
          candidate_credential_id: candidateCredential,
          previous_credential_id: existing?.credential_id ?? null,
          request_key: f.flowId,
          request_digest: "f".repeat(64),
          intent_hash: f.intentHash,
          audit_id: audit.id,
          effect_id: effectId,
          result_hash: "a".repeat(64),
          created_at: new Date().toISOString(),
        };
        const [subjectHash] =
          await tx`SELECT encode(digest(${subject},'sha256'),'hex') AS hash`;
        result.provider_subject_hash = subjectHash.hash;
        mutate(result);
        const [hash] =
          await tx`SELECT publishing_pilot_result_hash(jsonb_populate_record(NULL::publishing_pilot_connection_results,${JSON.stringify(result)}::jsonb)) AS hash`;
        result.result_hash = hash.hash;
        await tx`INSERT INTO publishing_pilot_connection_results SELECT (jsonb_populate_record(NULL::publishing_pilot_connection_results,${JSON.stringify(result)}::jsonb)).*`;
        await tx`UPDATE publishing_connections_oauth SET revision=revision+1,status='complete',pilot_terminal_result_id=${resultId} WHERE id=${f.flowId} AND revision=3`;
        await tx`INSERT INTO billing_pilot_capacity_effects(id,workspace_id,grant_id,allocation_id,generation,meter,producer,operation_id,actor_id,domain_operation,request_key,request_digest,intent_hash,effect,previous_resource_version,current_resource_version,before_state,after_state,units,audit_id,evidence_revision,result_hash) VALUES(${effectId},${f.workspaceId},${f.grantId},${f.allocationId},1,'publishing.connections','publishing',${f.flowId},${f.actor.userId},${`publishing.connection.${kind}`},${f.flowId},${"f".repeat(64)},${f.intentHash},${existing ? "refresh" : "create"},${previousRevision},${accountRevision},${existing ? "used" : "held"},'used',1,${audit.id},${resultId},${hash.hash})`;
        await tx`INSERT INTO billing_pilot_capacity_request_bindings(id,workspace_id,actor_id,domain_operation,request_key,request_digest,state,grant_id,allocation_id,generation,resource_id,operation_id,effect_id,audit_id) VALUES(${randomUUID()},${f.workspaceId},${f.actor.userId},${`publishing.connection.${kind}`},${f.flowId},${"f".repeat(64)},'committed',${f.grantId},${f.allocationId},1,${f.connectionId},${f.flowId},${effectId},${audit.id})`;
        await tx`UPDATE billing_pilot_allocation_generations SET state='used',row_version=row_version+1,current_effect_id=${effectId} WHERE allocation_id=${f.allocationId} AND generation=1`;
      });
      return { resultId, effectId, accountCredential };
    }

    async function refreshFlow(f: Flow) {
      const flowId = randomUUID();
      const [account] =
        await h.client`SELECT revision::text FROM publishing_accounts WHERE id=${f.connectionId}`;
      await h.client`INSERT INTO publishing_connections_oauth(id,workspace_id,actor_user_id,provider,state_hash,status,reservation_key,expires_at,pilot_protocol,pilot_mode,pilot_operation_id,pilot_grant_id,pilot_allocation_id,pilot_generation,pilot_reservation_id,pilot_policy_hash,pilot_session_hash,pilot_session_key_id,pilot_account_revision_at_start,pilot_request_key,pilot_request_digest,pilot_start_response,pilot_start_response_key_id) SELECT ${flowId},workspace_id,actor_user_id,provider,${randomUUID()},'pending',reservation_key,clock_timestamp()+interval '10 minutes',pilot_protocol,'refresh',${flowId},pilot_grant_id,pilot_allocation_id,pilot_generation,pilot_reservation_id,pilot_policy_hash,pilot_session_hash,pilot_session_key_id,${account.revision},${flowId},pilot_request_digest,pilot_start_response,pilot_start_response_key_id FROM publishing_connections_oauth WHERE id=${f.flowId}`;
      return { ...f, flowId };
    }

    async function failUnsent(f: Flow, terminal = false) {
      const resultId = randomUUID(),
        effectId = randomUUID();
      await h.client.begin(async (tx) => {
        const [flow] =
          await tx`SELECT revision::text,status,pilot_exchange_fence,pilot_discovery_hash FROM publishing_connections_oauth WHERE id=${f.flowId}`;
        const nextRevision = String(BigInt(String(flow.revision)) + BigInt(1));
        const [audit] =
          await tx`INSERT INTO identity_audit_events(workspace_id,actor_user_id,actor_kind,action,target_type,target_id,metadata) VALUES(${f.workspaceId},${terminal ? null : f.actor.userId},${terminal ? "system" : "user"},'publishing.connection.changed','account',${f.connectionId},'{"state":"reconnect_required"}'::jsonb) RETURNING id`;
        const result = {
          id: resultId,
          workspace_id: f.workspaceId,
          operation_id: f.flowId,
          connection_id: f.connectionId,
          flow_id: f.flowId,
          grant_id: f.grantId,
          allocation_id: f.allocationId,
          generation: 1,
          reservation_id: f.reservationId,
          actor_id: f.actor.userId,
          authority: terminal ? "terminal" : "owner",
          session_hash: "b".repeat(64),
          kind: "fail",
          reason: terminal ? "known_cleanup" : "user_denied",
          source_flow_revision: flow.revision,
          flow_revision: nextRevision,
          source_flow_status: flow.status,
          exchange_fence: flow.pilot_exchange_fence,
          provider_outcome_hash: flow.pilot_discovery_hash,
          previous_account_revision: null,
          account_revision: null,
          provider_subject_hash: null,
          credential_id: null,
          candidate_credential_id: null,
          previous_credential_id: null,
          request_key: f.flowId,
          request_digest: "f".repeat(64),
          intent_hash: f.intentHash,
          audit_id: audit.id,
          effect_id: effectId,
          result_hash: "a".repeat(64),
          created_at: new Date().toISOString(),
        };
        const [hash] =
          await tx`SELECT publishing_pilot_result_hash(jsonb_populate_record(NULL::publishing_pilot_connection_results,${JSON.stringify(result)}::jsonb)) AS hash`;
        result.result_hash = hash.hash;
        await tx`INSERT INTO publishing_pilot_connection_results SELECT (jsonb_populate_record(NULL::publishing_pilot_connection_results,${JSON.stringify(result)}::jsonb)).*`;
        await tx`UPDATE publishing_connections_oauth SET revision=revision+1,status='abandoned',pilot_terminal_result_id=${resultId} WHERE id=${f.flowId} AND revision=${flow.revision}`;
        await tx`INSERT INTO billing_pilot_capacity_effects(id,workspace_id,grant_id,allocation_id,generation,meter,producer,operation_id,actor_id,domain_operation,request_key,request_digest,intent_hash,effect,previous_resource_version,current_resource_version,before_state,after_state,units,audit_id,evidence_revision,result_hash) VALUES(${effectId},${f.workspaceId},${f.grantId},${f.allocationId},1,'publishing.connections','publishing',${f.flowId},${f.actor.userId},'publishing.connection.fail',${f.flowId},${"f".repeat(64)},${f.intentHash},'fail',NULL,${nextRevision},'held','released',1,${audit.id},${resultId},${hash.hash})`;
        await tx`INSERT INTO billing_pilot_capacity_request_bindings(id,workspace_id,actor_id,domain_operation,request_key,request_digest,state,grant_id,allocation_id,generation,resource_id,operation_id,effect_id,audit_id) VALUES(${randomUUID()},${f.workspaceId},${f.actor.userId},'publishing.connection.fail',${f.flowId},${"f".repeat(64)},'committed',${f.grantId},${f.allocationId},1,${f.connectionId},${f.flowId},${effectId},${audit.id})`;
        await tx`UPDATE billing_pilot_allocation_generations SET state='released',row_version=row_version+1,current_effect_id=${effectId} WHERE allocation_id=${f.allocationId} AND generation=1`;
      });
    }

    it("loads after the canonical eighteen migrations without creating another allowance", async () => {
      const [row] =
        await h.client`SELECT count(*)::int AS count FROM information_schema.columns WHERE table_schema=${h.namespace} AND table_name='publishing_connections_oauth' AND column_name LIKE 'pilot_%'`;
      expect(row.count).toBeGreaterThan(10);
      const owner = await h.ownerFixture();
      const [meter] =
        await h.client`SELECT meter_limit::text,totals_state,used::text,held::text,known_used_lower_bound::text,known_held_lower_bound::text FROM billing_pilot_usage WHERE workspace_id=${owner.workspaceId} AND meter='publishing.connections'`;
      expect(meter).toMatchObject({
        meter_limit: "5",
        totals_state: "unavailable",
        used: null,
        held: null,
      });
    });
    it("rejects every illegal native kind/reason/phase/evidence pairing", async () => {
      const [row] =
        await h.client`WITH cases AS (SELECT value AS item FROM jsonb_array_elements(${JSON.stringify(pilotConnectionSemanticsCases)}::jsonb)) SELECT count(*)::int AS total,count(*) FILTER(WHERE publishing_pilot_terminal_semantics(item->>'kind',item->>'reason',item->>'sourceFlowStatus',(item->>'exchangeFence')::uuid,item->>'providerOutcomeHash') IS DISTINCT FROM (item->>'expected')::boolean)::int AS mismatches FROM cases`;
      expect(row).toEqual({ total: 1200, mismatches: 0 });
    });
    it("accepts one exact immutable attach proof and rejects its later mutation", async () => {
      const f = await heldFlow();
      const completed = await attach(f);
      await expect(
        h.client`UPDATE publishing_pilot_connection_results SET session_hash=${"d".repeat(64)} WHERE id=${completed.resultId}`,
      ).rejects.toMatchObject({ code: "55000" });
      const [row] =
        await h.client`SELECT state,row_version::text FROM billing_pilot_allocation_generations WHERE allocation_id=${f.allocationId}`;
      expect(row).toEqual({ state: "used", row_version: "2" });
    });
    it.each([
      "session_hash",
      "provider_subject_hash",
      "credential_id",
      "audit_id",
      "generation",
    ])(
      "rejects a changed %s in an otherwise completed producer result",
      async (field) => {
        const f = await heldFlow();
        await expect(
          attach(f, (row) => {
            row[field] =
              field === "generation"
                ? 2
                : field.endsWith("_hash")
                  ? "d".repeat(64)
                  : randomUUID();
          }),
        ).rejects.toMatchObject({
          code: expect.stringMatching(/^235(?:03|14)$/u),
        });
        const [row] =
          await h.client`SELECT status,revision::text FROM publishing_connections_oauth WHERE id=${f.flowId}`;
        expect(row).toEqual({ status: "pending", revision: "1" });
        const [proof] =
          await h.client`SELECT count(*)::int AS count FROM publishing_pilot_connection_results WHERE workspace_id=${f.workspaceId}`;
        expect(proof.count).toBe(0);
      },
    );
    it("requires an exact numeric account successor and preserves provider identity", async () => {
      const f = await heldFlow();
      await attach(f);
      await expect(
        h.client`UPDATE publishing_accounts SET display_name='blind change' WHERE id=${f.connectionId}`,
      ).rejects.toMatchObject({ code: "23514" });
      await h.client`UPDATE publishing_accounts SET display_name='CAS change',revision=revision+1 WHERE id=${f.connectionId} AND revision=1`;
      await expect(
        h.client`UPDATE publishing_accounts SET provider_subject='substitution',revision=revision+1 WHERE id=${f.connectionId}`,
      ).rejects.toMatchObject({ code: "23514" });
    });
    it("does not admit a new exchange after the original grant is revoked", async () => {
      const f = await heldFlow();
      await h.client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=clock_timestamp() WHERE id=${f.grantId}`;
      const lease = new Date(Date.now() + 25_000).toISOString();
      await expect(
        h.client`UPDATE publishing_connections_oauth SET revision=revision+1,status='exchanging',pilot_exchange_revision=revision+1,pilot_exchange_fence=${randomUUID()},pilot_exchange_expires_at=${lease},lease_until=${lease} WHERE id=${f.flowId}`,
      ).rejects.toMatchObject({ code: "23514" });
    });
    it("does not rewrite the immutable initiating session or original allocation", async () => {
      const f = await heldFlow();
      await expect(
        h.client`UPDATE publishing_connections_oauth SET revision=revision+1,status='abandoned',pilot_session_hash=${"d".repeat(64)} WHERE id=${f.flowId}`,
      ).rejects.toMatchObject({ code: "55000" });
    });
    it("records held-to-released definite failure without inventing a connected account", async () => {
      const f = await heldFlow();
      await failUnsent(f);
      const [row] =
        await h.client`SELECT state FROM billing_pilot_allocation_generations WHERE allocation_id=${f.allocationId}`;
      expect(row.state).toBe("released");
      const [account] =
        await h.client`SELECT count(*)::int AS count FROM publishing_accounts WHERE id=${f.connectionId}`;
      expect(account.count).toBe(0);
    });
    it("allows repeated used-to-used refresh proofs on the same identity and generation", async () => {
      const f = await heldFlow();
      await attach(f);
      const first = await refreshFlow(f);
      await attach(first);
      const second = await refreshFlow(first);
      await attach(second);
      const [row] =
        await h.client`SELECT a.resource_id,a.current_generation::text,g.state,g.row_version::text FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation WHERE a.id=${f.allocationId}`;
      expect(row).toEqual({
        resource_id: f.connectionId,
        current_generation: "1",
        state: "used",
        row_version: "4",
      });
      const [effects] =
        await h.client`SELECT count(*)::int AS count FROM billing_pilot_capacity_effects WHERE allocation_id=${f.allocationId} AND effect='refresh'`;
      expect(effects.count).toBe(2);
    });
    it("can record original unsent cleanup after owner and grant revocation without new attachment", async () => {
      const f = await heldFlow();
      const replacement = randomUUID();
      await h.client.begin(async (tx) => {
        await tx`INSERT INTO users(id,clerk_user_id) VALUES(${replacement},${`replacement-${replacement}`})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${replacement})`;
        await tx`UPDATE identity_workspaces SET owner_user_id=${replacement},version=version+1 WHERE id=${f.workspaceId}`;
        await tx`DELETE FROM identity_memberships WHERE workspace_id=${f.workspaceId} AND user_id=${f.actor.userId}`;
        await tx`UPDATE billing_pilot_grants SET state='revoked',revoked_at=clock_timestamp() WHERE id=${f.grantId}`;
      });
      await failUnsent(f, true);
      const [row] =
        await h.client`SELECT state FROM billing_pilot_allocation_generations WHERE allocation_id=${f.allocationId}`;
      expect(row.state).toBe("released");
    });
    it("does not turn unknown exchange into a user-denial release", async () => {
      const f = await heldFlow();
      const lease = new Date(Date.now() + 25_000).toISOString();
      await h.client`UPDATE publishing_connections_oauth SET revision=revision+1,status='exchanging',pilot_exchange_revision=revision+1,pilot_exchange_fence=${randomUUID()},pilot_exchange_expires_at=${lease},lease_until=${lease} WHERE id=${f.flowId}`;
      await h.client`UPDATE publishing_connections_oauth SET revision=revision+1,status='exchange_unknown',lease_until=NULL WHERE id=${f.flowId}`;
      await expect(failUnsent(f)).rejects.toMatchObject({ code: "23514" });
      const [flow] =
        await h.client`SELECT status FROM publishing_connections_oauth WHERE id=${f.flowId}`;
      expect(flow.status).toBe("exchange_unknown");
      const [row] =
        await h.client`SELECT state FROM billing_pilot_allocation_generations WHERE allocation_id=${f.allocationId}`;
      expect(row.state).toBe("held");
    });
    it.each(["exchanging", "expired_exchanging", "exchange_unknown"])(
      "retains %s without an observed outcome during original terminal cleanup",
      async (phase) => {
        const f = await heldFlow();
        const lease = new Date(
          Date.now() + (phase === "expired_exchanging" ? 200 : 25_000),
        ).toISOString();
        await h.client`UPDATE publishing_connections_oauth SET revision=revision+1,status='exchanging',pilot_exchange_revision=revision+1,pilot_exchange_fence=${randomUUID()},pilot_exchange_expires_at=${lease},lease_until=${lease} WHERE id=${f.flowId}`;
        if (phase === "expired_exchanging")
          await new Promise((done) => setTimeout(done, 250));
        if (phase === "exchange_unknown")
          await h.client`UPDATE publishing_connections_oauth SET revision=revision+1,status='exchange_unknown',lease_until=NULL WHERE id=${f.flowId}`;
        await expect(failUnsent(f, true)).rejects.toMatchObject({
          code: "23514",
        });
        const [row] =
          await h.client`SELECT f.status,g.state FROM publishing_connections_oauth f JOIN billing_pilot_allocation_generations g ON g.allocation_id=f.pilot_allocation_id AND g.generation=f.pilot_generation WHERE f.id=${f.flowId}`;
        expect(row).toEqual({
          status: phase === "exchange_unknown" ? phase : "exchanging",
          state: "held",
        });
      },
    );
  },
);
