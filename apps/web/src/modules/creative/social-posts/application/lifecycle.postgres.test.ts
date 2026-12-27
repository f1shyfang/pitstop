import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  connect,
  type DatasetService,
  DatasetWorker,
  type Job,
} from "@repo/datasets-infrastructure";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres, { type Sql } from "postgres";
import { afterEach, expect, it, vi } from "vitest";
import type { AppDb, AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { confirmedContext, hash, textHash } from "../domain/context";
import type { Revision } from "../domain/revisions";
import { validationSignature } from "../domain/validation";
import { createSocialDatasetGeneration } from "../infrastructure/dataset-generation";
import { saveGeneratedSet } from "../infrastructure/revision-repository";
import {
  purgeSocialPartials,
  retireSocialSet,
} from "../infrastructure/social-cleanup";
import {
  attachReservation,
  loadOperationSource,
  type PreparationInput,
  saveBrief,
  saveConfirmed,
  saveOperationSource,
  savePreparation,
  savePreview,
} from "../infrastructure/source-repository";
import { contextInput, live } from "../testing/fixtures";
import type { SocialAccess, SocialOperationBinding } from "./ports";
import {
  executeRevision,
  type RevisionAction,
  type RevisionOwners,
  revisionInput,
} from "./revisions";

const config = {
  migrationsFolder: fileURLToPath(
    new URL("../../../../../drizzle/", import.meta.url),
  ),
};
const target = process.env.TEST_DATABASE_URL_UNPOOLED;
const approved = (url: URL) =>
  ["/test_social_l", "/test_social_erase"].includes(url.pathname);

function controlUrl(raw: string) {
  const u = new URL(raw);
  if (
    !["postgres:", "postgresql:"].includes(u.protocol) ||
    u.hostname !== "127.0.0.1" ||
    !u.port ||
    !approved(u) ||
    u.search ||
    u.hash
  )
    throw new Error(
      "Use an isolated loopback test_social_l or test_social_erase control database.",
    );
  return u;
}

// The history uses public-qualified objects. Create an empty database per
// scenario rather than rewriting the migrations or clearing a shared schema.
async function isolated(run: (client: Sql, url: string) => Promise<void>) {
  const url = controlUrl(target ?? "");
  const options = { prepare: false, onnotice: () => {}, connect_timeout: 5 };
  const control = postgres(url.href, { ...options, max: 1 });
  const name = `test_social_${randomUUID().replaceAll("-", "")}`;
  try {
    const [identity] =
      await control`select current_database() as db,inet_server_addr()::text as host`;
    expect(identity.db).toBe(url.pathname.slice(1));
    await control`create database ${control(name)} template template0`;
    url.pathname = `/${name}`;
    const client = postgres(url.href, { ...options, max: 3 });
    try {
      const [actual] =
        await client`select current_database() as db,inet_server_addr()::text as host`;
      expect(actual).toMatchObject({ db: name, host: identity.host });
      await run(client, url.href);
    } finally {
      await client.end();
      await control`drop database ${control(name)}`;
    }
  } finally {
    await control.end();
  }
}

const actorId = randomUUID(),
  workspaceId = randomUUID(),
  clerkUserId = randomUUID();
const scope = { actorId, workspaceId };
let db: AppDb;

const access = {
  actor: { userId: actorId, clerkUserId, sessionId: "secret-session" },
  workspaceId,
  permission: "generate",
  datasetWorkspaceId: randomUUID(),
  bindingVersion: 1,
  membershipVersion: 1,
} as SocialAccess;

async function fixture(tx: AppTx, post?: string, existingBrief?: string) {
  const {
    id: _id,
    revision: _revision,
    headVersion: _head,
    workspaceId: _workspace,
    ...fields
  } = contextInput().brief;
  const briefId = existingBrief ?? randomUUID(),
    revision = randomUUID();
  if (!existingBrief)
    await saveBrief(tx, scope, {
      briefId,
      revision: randomUUID(),
      fields: { ...fields, topic: "Prior sensitive topic" },
      expectedHeadVersion: 0,
    });
  await saveBrief(tx, scope, {
    briefId,
    revision,
    fields,
    expectedHeadVersion: existingBrief ? 2 : 1,
  });
  const {
    confirmedAt: _time,
    generationAdmissionUntil: _expiry,
    ...preview
  } = contextInput({
    brief: {
      ...fields,
      workspaceId,
      id: briefId,
      revision,
      headVersion: existingBrief ? 3 : 2,
    },
    id: randomUUID(),
    mode: post ? "rag" : "brand_only",
    examples: post
      ? contextInput().examples.map((e, i) =>
          i ? e : { ...e, ref: { ...e.ref, id: post } },
        )
      : [],
    bindingVersion: "1",
  });
  const { examples: _examples, ...input } = preview;
  const prep: PreparationInput = {
    ...input,
    id: randomUUID(),
    mode: preview.mode,
    candidates: [] as [],
  };
  await savePreparation(tx, scope, prep);
  await savePreview(tx, scope, prep.id, preview);
  const context = confirmedContext({
    ...preview,
    id: randomUUID(),
    confirmedAt: new Date().toISOString(),
    generationAdmissionUntil: new Date(Date.now() + 60000).toISOString(),
  });
  return { prep, preview, context };
}

async function initialize(client: Sql) {
  db = drizzle(client, { schema });
  await migrate(db, config);
  const { datasetWorkspaceId } = access;
  await client.begin(async (tx) => {
    await tx`INSERT INTO users(id,clerk_user_id) VALUES(${actorId},${clerkUserId})`;
    await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Social',${actorId})`;
    await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${actorId})`;
    await tx`INSERT INTO creative_social_permissions(workspace_id,actor_id,clerk_user_id,can_generate,can_read,can_write) VALUES(${workspaceId},${actorId},${clerkUserId},true,true,true)`;
    await tx`INSERT INTO dataset_workspaces(id,name) VALUES(${datasetWorkspaceId},'dataset')`;
    await tx`INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES(${datasetWorkspaceId},${clerkUserId},'consumer')`;
    await tx`INSERT INTO identity_dataset_bindings(workspace_id,dataset_workspace_id,approved_by) VALUES(${workspaceId},${datasetWorkspaceId},${actorId})`;
  });
}

afterEach(() => vi.unstubAllEnvs());
it.runIf(target && approved(new URL(target)))(
  "protects selection, recovery, validation, revocation and deletion in native owner transactions",
  async () => {
    await isolated(async (client) => {
      await initialize(client);
      const { context, preview } = await db.transaction((tx) => fixture(tx));
      const setId = randomUUID();
      const rows: Revision[] = [1, 2, 3].map((slot) => ({
        workspaceId,
        setId,
        id: randomUUID(),
        context,
        parentId: null,
        origin: "generated",
        variantId: `${setId}:${slot}`,
        body: `Sensitive draft ${slot}.`,
      }));
      const [first, sibling] = rows;
      const binding: SocialOperationBinding = {
        ...scope,
        operationId: setId,
        contextId: context.id,
        purpose: "full",
        mode: "brand_only",
        platform: "x",
        subject: context.brief.subject,
        briefRevision: context.brief.revision,
        briefHeadVersion: 2,
        bindingVersion: 1,
        use: "generation",
        target: null,
        modelManifestVersion: context.modelManifestVersion,
        policyVersion: context.policyVersion,
        stagePlanVersion: context.stagePlanVersion,
        inputHash: hash("input"),
        requestHash: hash("request"),
        quoteId: randomUUID(),
      };
      const hold = randomUUID();
      await db.transaction(async (tx) => {
        await saveConfirmed(tx, scope, preview.id, context);
        await saveGeneratedSet(tx, actorId, rows);
        await saveOperationSource(tx, access, binding, {
          purpose: "full",
          setId,
        });
        await attachReservation(tx, binding, hold);
        // A second abandoned full quote has no live billing reservation
        // and must not pin this confirmation for the lifetime of the workspace.
        const unused = randomUUID();
        await saveOperationSource(
          tx,
          access,
          { ...binding, operationId: unused, quoteId: randomUUID() },
          { purpose: "full", setId: unused },
        );
      });
      const result = {
        variants: rows.map((row) => ({
          revisionId: row.id,
          text: row.body,
          validation: { signature: hash("check"), findings: [] },
        })),
      };
      await client`INSERT INTO creative_social_text_operations(workspace_id,actor_id,operation_id,set_id,reservation_id,state,request,result)
      VALUES(${workspaceId},${actorId},${setId},${setId},${hold},${JSON.stringify({ id: setId, purpose: "full", phase: "completed", version: 1 })},
        ${JSON.stringify({ inputHash: binding.inputHash, purpose: "full" })},${JSON.stringify(result)})`;
      const insertCheck = async (state: "valid" | "blocked") => {
        const signature = validationSignature(
          context,
          first.body,
          context.modelManifestVersion,
        );
        await client`INSERT INTO creative_social_validations(workspace_id,revision_id,validation_id,context_signature,signature,checker_policy,state,findings)
        VALUES(${workspaceId},${first.id},${randomUUID()},${context.signature},${signature},${context.modelManifestVersion},${state},'[]')`;
      };
      await insertCheck("valid");
      let revoked = false;
      let policy = context.policyVersion;
      let manifest = context.modelManifestVersion;
      // The sources owner is tested separately. Identity, grants, storage, CAS
      // and erasure below run against the actual migrated owner tables.
      const owners: RevisionOwners = {
        authorize: async (_tx, _access, c) => ({
          live: {
            ...live(c),
            lineageQuarantined: revoked,
            requiredPolicyVersion: policy,
          },
          currentManifestVersion: manifest,
        }),
        quote: vi.fn(),
        enqueue: vi.fn(),
      };
      function run(
        action: RevisionAction,
        path: string,
        payload: Record<string, unknown> = {},
      ) {
        return db.transaction((tx) =>
          executeRevision(
            tx,
            access,
            path,
            revisionInput(action, { workspaceId, ...payload }),
            owners,
          ),
        );
      }
      const command = (version: number) => ({
        expectedSelectionVersion: version,
        operationId: randomUUID(),
      });
      const validation = {
        ...binding,
        purpose: "validate" as const,
        operationId: randomUUID(),
        quoteId: randomUUID(),
        inputHash: hash("validation"),
        requestHash: hash("validation-request"),
      };
      await db.transaction((tx) =>
        saveOperationSource(tx, access, validation, {
          purpose: "validate",
          expectedSelectionVersion: 0,
          revisionId: first.id,
          text: first.body,
          processing: "allowed",
        }),
      );
      const select = { ...command(0), revisionId: first.id };
      expect(await run("select", setId, select)).toMatchObject({
        selection: { version: 1, revisionId: first.id },
      });
      expect(await run("select", setId, select)).toMatchObject({
        selection: { version: 1 },
      });
      // A newer selection version cannot be substituted into a paid quote
      // even when the selected revision itself has not changed.
      for (const expectedSelectionVersion of [0, 1]) {
        await expect(
          run("validate", first.id, {
            operationId: validation.operationId,
            quoteId: validation.quoteId,
            expectedSelectionVersion,
            consent: true,
          }),
        ).rejects.toThrow("SELECTION_CONFLICT");
      }
      expect(owners.enqueue).not.toHaveBeenCalled();
      await expect(
        run("copy", setId, { ...command(1), revisionId: first.id }),
      ).rejects.toThrow("ACCEPTANCE_REQUIRED");
      await run("accept", first.id, { ...command(1), acknowledgements: [] });
      const copy = { ...command(1), revisionId: first.id };
      expect(await run("copy", setId, copy)).toEqual({ text: first.body });
      manifest = "unrelated-generator-rotation";
      expect(await run("read", first.variantId)).toMatchObject({
        accepted: true,
      });
      expect(await run("copy", setId, copy)).toEqual({ text: first.body });
      policy = "new-validation-policy";
      await expect(run("copy", setId, copy)).rejects.toThrow("CONTEXT_STALE");
      policy = context.policyVersion;
      manifest = context.modelManifestVersion;
      const edit = {
        ...command(1),
        revisionId: sibling.id,
        body: "Unrelated edit.",
      };
      const edited = await run("edit", sibling.variantId, edit);
      expect(await run("edit", sibling.variantId, edit)).toEqual(edited);
      await expect(
        run("edit", sibling.variantId, { ...edit, body: "replacement" }),
      ).rejects.toThrow("IDEMPOTENCY_CONFLICT");
      expect(
        await run("export", setId, { ...command(1), revisionId: first.id }),
      ).toEqual({ text: first.body });
      revoked = true;
      await expect(run("copy", setId, copy)).rejects.toThrow(
        "SOURCE_QUARANTINED",
      );
      await expect(run("read", first.variantId)).rejects.toThrow(
        "SOURCE_QUARANTINED",
      );
      revoked = false;
      await client`UPDATE creative_social_permissions SET can_write=false WHERE workspace_id=${workspaceId}`;
      await expect(
        run("select", setId, { ...command(1), revisionId: first.id }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await client`UPDATE creative_social_permissions SET can_write=true WHERE workspace_id=${workspaceId}`;
      await insertCheck("blocked");
      await expect(run("copy", setId, copy)).rejects.toThrow(
        "VALIDATION_REQUIRED",
      );
      const recovery = {
        ...preview,
        id: randomUUID(),
        use: "revision_recovery" as const,
        target: {
          variantId: first.variantId,
          revisionId: first.id,
          textHash: textHash(first.body),
          selectionVersion: 1,
        },
      };
      const confirmed = confirmedContext({
        ...recovery,
        id: randomUUID(),
        confirmedAt: new Date().toISOString(),
        generationAdmissionUntil: null,
      });
      await db.transaction(async (tx) => {
        const { examples: _examples, ...input } = recovery;
        const prep = {
          ...input,
          id: randomUUID(),
          mode: "brand_only" as const,
          candidates: [] as [],
        };
        await savePreparation(tx, scope, prep);
        await savePreview(tx, scope, prep.id, recovery);
        await saveConfirmed(tx, scope, recovery.id, confirmed);
      });
      await run("adopt", first.variantId, {
        ...command(1),
        revisionId: first.id,
        contextId: confirmed.id,
      });
      expect(await run("read", first.variantId)).toMatchObject({
        body: first.body,
        contextId: confirmed.id,
        validation: null,
        accepted: false,
        selection: { version: 2 },
      });
      await expect(run("erase", setId, command(1))).rejects.toThrow(
        "SELECTION_CONFLICT",
      );
      await client`UPDATE identity_dataset_bindings SET enabled=false,version=version+1 WHERE workspace_id=${workspaceId}`;
      await client`UPDATE creative_social_permissions SET can_write=false WHERE workspace_id=${workspaceId}`;
      await expect(run("erase", setId, command(2))).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await client`UPDATE creative_social_permissions SET can_write=true WHERE workspace_id=${workspaceId}`;
      await run("archive", setId, command(2));
      await expect(run("read", first.variantId)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      const erase = command(2);
      await run("erase", setId, erase);
      expect(await run("erase", setId, erase)).toMatchObject({ erased: true });
      await expect(
        db.transaction((tx) => loadOperationSource(tx, binding)),
      ).rejects.toThrow("ERASED_OPERATION");
      expect(
        await client`SELECT revision_id FROM creative_social_revisions`,
      ).toHaveLength(0);
      expect(
        await client`SELECT * FROM creative_social_contexts WHERE "use"='revision_recovery'`,
      ).toHaveLength(0);
      for (const table of [
        "creative_social_briefs",
        "creative_social_brief_versions",
        "creative_social_operation_work",
        "creative_social_contexts",
        "creative_social_acceptances",
        "creative_social_validations",
      ])
        expect(
          await client`SELECT * FROM ${client(table)} WHERE workspace_id=${workspaceId}`,
        ).toHaveLength(0);
      expect(
        await client`SELECT request_hash FROM creative_social_operation_bindings`,
      ).toEqual(
        expect.arrayContaining([
          { request_hash: binding.requestHash },
          { request_hash: validation.requestHash },
        ]),
      );
      await expect(
        db.transaction((tx) => loadOperationSource(tx, validation)),
      ).rejects.toThrow("ERASED_OPERATION");
      expect(
        JSON.stringify(
          await client`SELECT result FROM creative_social_text_operations`,
        ),
      ).not.toContain("Sensitive");
      vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
      vi.stubEnv("INTERNAL_JOB_TOKEN", randomUUID());
      const service = serviceCapabilityForCli("creative.jobs.run");
      const pending = async (hours: number) => {
        const deadline = Date.now() - hours * 3600000;
        await client`UPDATE creative_social_text_operations SET state=state||${JSON.stringify({ phase: "reconciliation_pending", deadline })}::jsonb,
           result=${JSON.stringify(result)}`;
        return db.transaction((tx) => purgeSocialPartials(tx, service));
      };
      expect(await pending(22)).toBe(0);
      expect(await pending(23.5)).toBe(1);
      expect(
        await client`SELECT result,reservation_id,state->>'phase' AS phase FROM creative_social_text_operations`,
      ).toEqual([
        { result: null, reservation_id: hold, phase: "reconciliation_pending" },
      ]);
      await client`UPDATE creative_social_text_operations SET state=state||'{"phase":"failed"}'::jsonb,result=${JSON.stringify(result)}`;
      expect(
        await db.transaction((tx) => purgeSocialPartials(tx, service)),
      ).toBe(1);
      expect(
        await db.transaction((tx) => purgeSocialPartials(tx, service)),
      ).toBe(0);
    });
  },
  60000,
);

it.runIf(target && approved(new URL(target)))(
  "keeps shared evidence on draft deletion, then retries Dataset erasure without access after unbinding",
  async () =>
    isolated(async (client, url) => {
      await initialize(client);
      vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
      vi.stubEnv("INTERNAL_JOB_TOKEN", randomUUID());
      const service = serviceCapabilityForCli("creative.jobs.run");
      const drain = (limit = 50) =>
        db.transaction((tx) => purgeSocialPartials(tx, service, limit));
      const post = randomUUID(),
        hold = randomUUID(),
        firstSet = randomUUID(),
        secondSet = randomUUID();
      const { prep, preview, context } = await db.transaction((tx) =>
        fixture(tx, post),
      );
      const binding: SocialOperationBinding = {
        ...scope,
        operationId: prep.id,
        contextId: prep.id,
        purpose: "prepare",
        mode: "rag",
        platform: "x",
        subject: context.brief.subject,
        briefRevision: context.brief.revision,
        briefHeadVersion: 2,
        bindingVersion: 1,
        use: "generation",
        target: null,
        modelManifestVersion: context.modelManifestVersion,
        policyVersion: context.policyVersion,
        stagePlanVersion: context.stagePlanVersion,
        inputHash: hash("preparation"),
        requestHash: hash("preparation-request"),
        quoteId: randomUUID(),
      };
      await db.transaction(async (tx) => {
        await saveOperationSource(tx, access, binding, { purpose: "prepare" });
        await attachReservation(tx, binding, hold);
        await saveConfirmed(tx, scope, preview.id, context);
        for (const setId of [firstSet, secondSet]) {
          await saveGeneratedSet(
            tx,
            actorId,
            [1, 2, 3].map((slot) => ({
              workspaceId,
              setId,
              id: randomUUID(),
              context,
              parentId: null,
              origin: "generated",
              variantId: `${setId}:${slot}`,
              body: `Private ${slot}.`,
            })),
          );
        }
      });
      const result = {
        preparation: {
          conflictsCompleted: true,
          relevanceCompleted: true,
          conflicts: [],
          relevance: [],
        },
        candidates: context.examples,
      };
      const state = {
        id: prep.id,
        purpose: "prepare",
        phase: "completed",
        version: 3,
      };
      await client`INSERT INTO creative_social_text_operations(workspace_id,actor_id,operation_id,reservation_id,state,request,result)
      VALUES(${workspaceId},${actorId},${prep.id},${hold},${JSON.stringify(state)},
        ${JSON.stringify({ inputHash: binding.inputHash, purpose: "prepare" })},${JSON.stringify(result)})`;
      await db.transaction((tx) =>
        retireSocialSet(tx, workspaceId, firstSet, 0, "erase"),
      );
      expect(
        await client`SELECT set_id FROM creative_social_draft_sets`,
      ).toEqual([{ set_id: secondSet }]);
      expect(
        await client`SELECT context_id FROM creative_social_contexts`,
      ).toHaveLength(3);
      expect(
        await client`SELECT result FROM creative_social_text_operations`,
      ).toEqual([{ result }]);
      const dataset = access.datasetWorkspaceId;
      await client`INSERT INTO dataset_posts(id,workspace_id,deleted_at) VALUES(${post},${dataset},now())`;
      const reload = () =>
        db.transaction((tx) =>
          createSocialDatasetGeneration({ dimensions: 1 }).reload(
            tx,
            access,
            "x",
            [context.examples[0].ref],
          ),
        );
      // Live eligibility is denied before the asynchronous cleanup job runs.
      await expect(reload()).rejects.toThrow("SOURCE_QUARANTINED");
      await client`UPDATE identity_dataset_bindings SET enabled=false,version=version+1 WHERE workspace_id=${workspaceId}`;
      const [job] = await client<
        Job[]
      >`INSERT INTO dataset_jobs(workspace_id,subject_id,stage,manifest,payload,status,lease_token,lease_expires_at)
      VALUES(${dataset},${post},'delete','test','{"kind":"posts"}','processing',gen_random_uuid(),now()+interval '1 hour') RETURNING *`;
      const connection = connect(url);
      try {
        await new DatasetWorker(
          { db: connection.db } as DatasetService,
          {} as ConstructorParameters<typeof DatasetWorker>[1],
        ).cleanup(job);
      } finally {
        await connection.close();
      }
      expect(await client`SELECT * FROM creative_social_cleanup`).toHaveLength(
        3,
      );
      // Simulate an in-flight attempt. No orphan is exposed by a
      // half-completed purge, and a blocked first item cannot starve later jobs.
      await client`UPDATE creative_social_text_operations SET state=state||'{"phase":"validating"}'::jsonb`;
      await client`INSERT INTO creative_social_cleanup(workspace_id,resource_type,resource_id,purge_at)
       VALUES(${workspaceId},'dataset_context','already-erased',now())`;
      expect(await drain()).toBe(1);
      expect(
        await client`SELECT * FROM creative_social_cleanup WHERE purge_at>now()`,
      ).toHaveLength(3);
      expect(
        await client`SELECT set_id FROM creative_social_draft_sets`,
      ).toEqual([{ set_id: secondSet }]);
      await client`UPDATE creative_social_text_operations SET state=${JSON.stringify(state)}`;
      await client`UPDATE creative_social_cleanup SET purge_at=now()`;
      expect(await drain()).toBe(3);
      await expect(reload()).rejects.toThrow("SOURCE_QUARANTINED");
      expect(await drain()).toBe(0);
      for (const table of [
        "creative_social_revisions",
        "creative_social_contexts",
        "creative_social_operation_work",
        "creative_social_cleanup",
        "creative_social_draft_sets",
        "creative_social_brief_versions",
      ])
        expect(
          await client`SELECT * FROM ${client(table)} WHERE workspace_id=${workspaceId}`,
        ).toHaveLength(0);
      expect(
        await client`SELECT state,reservation_id,result FROM creative_social_text_operations`,
      ).toEqual([
        {
          state,
          reservation_id: hold,
          result: { preparation: result.preparation },
        },
      ]);
      expect(
        await client`SELECT request_hash FROM creative_social_operation_bindings`,
      ).toEqual([{ request_hash: binding.requestHash }]);
      expect(
        await client`SELECT erased FROM creative_social_replay_tombstones WHERE operation_id=${prep.id}`,
      ).toEqual([{ erased: true }]);
      expect(
        await client`SELECT enabled FROM identity_dataset_bindings`,
      ).toEqual([{ enabled: false }]);
      await expect(
        db.transaction((tx) => loadOperationSource(tx, binding)),
      ).rejects.toThrow("ERASED_OPERATION");
    }),
  60000,
);

it.runIf(target && approved(new URL(target)))(
  "remembers the erased newer head until the last older set retires, protecting independent edits",
  async () =>
    isolated(async (client) => {
      await initialize(client);
      for (const independent of [false, true]) {
        const add = async (briefId?: string) =>
          db.transaction(async (tx) => {
            const { context, preview } = await fixture(tx, undefined, briefId);
            const setId = randomUUID();
            await saveConfirmed(tx, scope, preview.id, context);
            await saveGeneratedSet(
              tx,
              actorId,
              [1, 2, 3].map((slot) => ({
                workspaceId,
                setId,
                id: randomUUID(),
                context,
                parentId: null,
                origin: "generated",
                variantId: `${setId}:${slot}`,
                body: `Sensitive ${slot}`,
              })),
            );
            return {
              brief: context.brief,
              erase: () =>
                db.transaction((inner) =>
                  retireSocialSet(inner, workspaceId, setId, 0, "erase"),
                ),
            };
          });
        const older = await add();
        const newer = await add(older.brief.id);
        await newer.erase();
        expect(
          await client`SELECT head_version FROM creative_social_brief_versions WHERE is_head`,
        ).toEqual([{ head_version: 3 }]);
        if (independent) {
          const {
            id,
            workspaceId: _workspace,
            revision: _revision,
            headVersion,
            ...fields
          } = newer.brief;
          await db.transaction((tx) =>
            saveBrief(tx, scope, {
              briefId: id,
              revision: randomUUID(),
              fields: { ...fields, topic: "Keep this edit" },
              expectedHeadVersion: headVersion,
            }),
          );
        }
        await older.erase();
        expect(
          await client`SELECT head_version FROM creative_social_brief_versions`,
        ).toEqual(independent ? [{ head_version: 4 }] : []);
        expect(
          await client`SELECT * FROM creative_social_cleanup`,
        ).toHaveLength(0);
      }
    }),
  60000,
);
