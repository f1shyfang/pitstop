import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres, { type Sql } from "postgres";
import { expect, it, vi } from "vitest";
import { GET } from "@/app/api/creative/social-posts/capabilities/route";
import { POST as grant } from "@/app/api/identity/social-permissions/route";
import { requireActor } from "@/lib/auth/actor";
import { closeDb, getDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { decideSocialAttestations } from "@/modules/brand/application/social-attestations";
import { runSocialBatch } from "@/modules/creative/social-posts/infrastructure/social-worker";
import { socialCommand } from "@/modules/creative/social-posts/presentation/commands";
import { bindDatasetWorkspaceWithDb } from "@/modules/identity/application/dataset-bindings";

// Only the external session and HTTP transport are simulated. This is a local
// contract test, separate from a real Clerk and approved Gateway staging run.
const session = vi.hoisted(() => ({
  userId: null as string | null,
  sessionId: "local",
}));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => session }));
export const control = process.env.TEST_DATABASE_URL_UNPOOLED;
const origin = "https://social.test";
export const nativeEnabled =
  !!control && /^\/test_social_(j|q|qr)$/.test(new URL(control).pathname);
export function request(path: string, data: object, method = "POST") {
  const url = new URL(`/api/creative/social-posts/${path}`, origin);
  if (method === "GET")
    url.searchParams.set(
      "workspaceId",
      String(Reflect.get(data, "workspaceId")),
    );
  return new Request(url, {
    method,
    headers: {
      "content-type": "application/json",
      origin,
      "sec-fetch-site": "same-origin",
    },
    body: method === "GET" ? undefined : JSON.stringify(data),
  });
}
export function capabilities(workspaceId: string) {
  return GET(request("capabilities", { workspaceId }, "GET"));
}
const modes = ["brand_only", "rag"];
const generator = {
  id: "vendor/write",
  servedId: "write-release",
  provider: "vendor",
};
const checker = {
  id: "vendor/check",
  servedId: "check-release",
  provider: "vendor",
};
const pin = {
  id: "openai/vector",
  servedId: "vector",
  provider: "openai",
  version: "v1",
  dimensions: 3,
};
function output(model: typeof checker, body: unknown) {
  return {
    modelId: model.id,
    servedModelId: model.servedId,
    responseId: "fixture",
    output: body,
  };
}
export const generation = {
  schemaVersion: 1,
  variants: [
    "Take one small step today.",
    "Which tool helps you most?",
    "Make time for practical work.",
  ].map((text, index) => ({
    slot: index + 1,
    text,
    angle: `approach ${index}`,
    rationale: "r",
    proposedFactRefs: [],
    proposedPatternRefs: [],
  })),
};
export function review(ids: string[]) {
  return {
    conflictsCompleted: true,
    conflicts: [],
    relevanceCompleted: true,
    relevance: ids.map((exampleId) => ({
      exampleId,
      topic: "direct",
      audience: "same",
      objective: "same",
    })),
  };
}
export function validation(ids: string[]) {
  return {
    claimsCompleted: true,
    claims: [],
    rulesCompleted: true,
    rules: [],
    originalityCompleted: true,
    originality: ids.map((exampleId) => ({
      exampleId,
      verdict: "distinct",
      reason: "Different wording.",
    })),
  };
}
export function response(
  stage: "prepare" | "generate" | "validate" | "embed",
  ids: string[] = [],
) {
  const modelId =
    stage === "generate"
      ? generator.servedId
      : stage === "embed"
        ? pin.servedId
        : checker.servedId;
  const response = { modelId, id: randomUUID() };
  if (stage === "embed")
    return Response.json({
      response,
      embeddings: [[1, 0, 0]],
      usage: { tokens: 2 },
    });
  const body =
    stage === "prepare"
      ? review(ids)
      : stage === "generate"
        ? generation
        : validation(ids);
  return Response.json({
    response,
    content: [{ type: "text", text: JSON.stringify(body) }],
    finishReason: { unified: "stop" },
    usage: { inputTokens: { total: 20 }, outputTokens: { total: 10 } },
  });
}
function configure(url: string, rag: boolean) {
  const manifest = {
    version: "v1",
    approvedBy: "fixture",
    promptVersion: "social-prompts-v1",
    schemaVersion: "social-schemas-v1",
    tokenizerVersion: "utf8-bytes-v1",
    budgetVersion: "social-limits-v1",
    contextWindow: 32000,
    framingTokenReserve: 100,
    generator,
    checker,
  };
  const evidence = {
    version: "v1",
    generate: output(generator, generation),
    prepare: output(checker, review([])),
    validate: output(checker, validation([])),
    embedding: output(pin, { dimensions: 3 }),
  };
  for (const [key, value] of Object.entries({
    DATABASE_URL: url,
    DATABASE_URL_UNPOOLED: url,
    APP_ORIGIN: origin,
    INTERNAL_JOB_TOKEN: randomUUID(),
    INTERNAL_JOB_SCOPES: "creative.jobs.run",
    SOCIAL_DEPLOYMENT_ID: "local",
    SOCIAL_POLICY_VERSION: "v1",
    SOCIAL_SETTLEMENT_POLICY_VERSION: "v1",
    SOCIAL_HEALTH_MAX_AGE_SECONDS: "120",
    AI_GATEWAY_API_KEY: "local-only",
    SOCIAL_GENERATION_MODEL_MANIFEST: JSON.stringify(manifest),
    SOCIAL_GENERATION_MODEL_EVIDENCE: JSON.stringify(evidence),
    SOCIAL_GENERATION_EMBEDDING: rag ? JSON.stringify(pin) : "",
    DATASETS_ENABLED: String(rag),
    DATASET_EMBEDDING_MODEL: "vector",
    DATASET_MAX_AI_CALLS: rag ? "10" : "0",
  }))
    vi.stubEnv(key, value);
}
export const signIn = (id: string | null) => {
  session.userId = id;
};
export async function tenant(
  db: Sql,
  platform: "x" | "linkedin" = "x",
  options: { unconfigured?: boolean; cold?: boolean; textOnly?: boolean } = {},
) {
  const actorId = randomUUID(),
    clerkId = `user_${randomUUID()}`,
    workspaceId = randomUUID(),
    dataset = randomUUID(),
    brandId = randomUUID(),
    account = randomUUID();
  signIn(clerkId);
  await db.begin(async (t) => {
    await t`insert into users(id,clerk_user_id) values(${actorId},${clerkId})`;
    await t`insert into identity_workspaces(id,name,owner_user_id) values(${workspaceId},'Test',${actorId})`;
    await t`insert into identity_memberships(workspace_id,user_id) values(${workspaceId},${actorId})`;
    await t`insert into dataset_workspaces(id,name) values(${dataset},'Examples')`;
    await t`insert into dataset_memberships(workspace_id,user_id,role) values(${dataset},${clerkId},'administrator')`;
    const fact = (value: string) => ({
      value,
      provenance: { source: "user", actorId },
    });
    await t`insert into brand_profiles(id,workspace_id,revision,fields) values(${brandId},${workspaceId},1,${JSON.stringify({ name: fact("Acme"), whatYouDo: fact("Make tools") })}::text::jsonb)`;
    await t`insert into billing_accounts(id,owner_actor_id) values(${account},${actorId})`;
    await t`insert into billing_workspace_links(account_id,workspace_id,ownership_version,state) values(${account},${workspaceId},${actorId},'active')`;
    await t`insert into billing_subscriptions(account_id,provider,status,catalog_version,paid_period_start,paid_period_end) values(${account},'test','active','approved',now()-interval '1 day',now()+interval '1 day')`;
    await t`insert into billing_credit_lots(account_id,origin_kind,origin_key,grant_period,units,available) values(${account},'subscription','test','period',100,100)`;
    // CONTROL deliberately exercises an approved flag with no usable adapter.
    // Text-only proofs can also disable the workspace flag independently.
    if (!options.unconfigured) {
      await t`insert into creative_social_rollouts(workspace_id,deployment_id,brand_only,rag,approved_by,approved_at) values(${workspaceId},'local',true,${!options.textOnly},${actorId},now())`;
    }
  });
  const actor = await requireActor();
  const scope = { actor, workspaceId };
  const decision = {
    processing: "allowed",
    publicOutput: "allowed",
    qualifiers: [],
    validFrom: null,
    validUntil: null,
  };
  await bindDatasetWorkspaceWithDb(getDb(), actor, workspaceId, {
    datasetWorkspaceId: dataset,
    expectedVersion: 0,
    enabled: true,
  });
  const granted = await grant(
    new Request(
      `${origin}/api/identity/social-permissions?workspaceId=${workspaceId}`,
      {
        method: "POST",
        headers: {
          origin,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          actorId,
          expectedVersion: 0,
          read: true,
          write: true,
          generate: true,
        }),
      },
    ),
  );
  expect(granted.status).toBe(200);
  expect(
    await db`select actor_user_id from identity_audit_events where workspace_id=${workspaceId} and action='identity.social_permissions.changed'`,
  ).toEqual([{ actor_user_id: actorId }]);
  await getDb().transaction(async (tx) => {
    await decideSocialAttestations(tx, scope, {
      action: "confirm",
      expectedVersion: 0,
      expectedRevision: 1,
      identity: decision,
      business_summary: decision,
      platform,
      productId: null,
      speakerId: null,
      modes,
      rules: [],
    });
  });
  if (!options.unconfigured && !options.cold)
    await runSocialBatch(serviceCapabilityForCli("creative.jobs.run"));
  const command = async (
    action: Parameters<typeof socialCommand>[0],
    id: string,
    body: object,
    method = "POST",
  ) => {
    const res = await socialCommand(action)(
      request(action, { workspaceId, ...body }, method),
      { params: Promise.resolve(id ? { id } : {}) },
    );
    const value = await res.json();
    expect(res.status, `${action} ${value.error?.code ?? ""}`).toBe(200);
    return value;
  };
  return {
    workspaceId,
    actorId,
    clerkId,
    account,
    dataset,
    brandId,
    platform,
    command,
  };
}

export async function isolated(
  rag: boolean,
  run: (
    db: Sql,
    transport: ReturnType<typeof vi.fn<typeof fetch>>,
  ) => Promise<void>,
) {
  if (!control || !nativeEnabled)
    throw new Error("Dedicated control database required");
  const u = new URL(control);
  if (
    u.hostname !== "127.0.0.1" ||
    !u.port ||
    u.search ||
    u.hash ||
    !["postgres:", "postgresql:"].includes(u.protocol)
  )
    throw new Error("Local PostgreSQL required");
  const name = `social_proof_${randomUUID().replaceAll("-", "")}`;
  const admin = postgres(control, { max: 1, onnotice: () => {} });
  const transport = vi
    .fn<typeof fetch>()
    .mockRejectedValue(new Error("Unexpected external request"));
  vi.stubGlobal("fetch", transport);
  try {
    await admin`create database ${admin(name)} template template0`;
    u.pathname = `/${name}`;
    configure(u.href, rag);
    const db = postgres(u.href, { max: 2, prepare: false, onnotice: () => {} });
    try {
      await migrate(getDb(), {
        migrationsFolder: fileURLToPath(
          new URL("../../../drizzle/", import.meta.url),
        ),
      });
      const pricedActions = Object.fromEntries(
        ["prepare", "generate", "refine", "validate"].map((action) => [
          `creative.social.${action}`,
          {
            feature: "social",
            units: "1",
            inputSchema: {
              type: "object",
              additionalProperties: false,
              required: ["requestHash"],
              properties: {
                requestHash: { type: "string", minLength: 64, maxLength: 64 },
              },
            },
            outputPolicy: {
              mode: "fixed",
              outputCount: action === "generate" ? 3 : 1,
            },
          },
        ]),
      );
      await db`insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at) values('approved',${JSON.stringify({ features: { social: true }, pricedActions })}::text::jsonb,'fixture','test',now(),now())`;
      await run(db, transport);
    } finally {
      await closeDb();
      await db.end();
      await admin`drop database ${admin(name)}`;
    }
  } finally {
    signIn(null);
    await admin.end();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
}

if (
  expect.getState().testPath?.endsWith("retrieval-runtime.postgres.test.ts")
) {
  it.runIf(nativeEnabled)(
    "boots the deployed capability route without a paid probe and observes revocation",
    async () => {
      await isolated(true, async (db, transport) => {
        expect((await capabilities("invalid")).status).toBe(401);
        const { workspaceId, account } = await tenant(db);
        expect((await capabilities("invalid")).status).toBe(400);
        const get = () => capabilities(workspaceId);
        expect(await (await get()).json()).toEqual({
          available: true,
          modes: ["brand_only"],
        });
        async function blocked() {
          const res = await get();
          expect(res.status).toBe(503);
          expect(res.headers.get("cache-control")).toBe("private, no-store");
          expect(await res.json()).toMatchObject({
            available: false,
            modes: [],
            code: "FOUNDATION_UNAVAILABLE",
          });
        }
        const evidence = process.env.SOCIAL_GENERATION_MODEL_EVIDENCE;
        vi.stubEnv("SOCIAL_GENERATION_MODEL_EVIDENCE", "");
        await blocked();
        vi.stubEnv("SOCIAL_GENERATION_MODEL_EVIDENCE", evidence);
        await db`update brand_social_defaults set platform='linkedin'`;
        await blocked();
        await db`update brand_social_defaults set platform='x'`;
        await db`update creative_social_health set settlement_checked_at=now()-interval '5 min'`;
        await blocked();
        await runSocialBatch(serviceCapabilityForCli("creative.jobs.run"));
        expect((await get()).status).toBe(200);
        await db`alter table creative_social_contexts rename to offline_contexts`;
        await blocked();
        await db`alter table offline_contexts rename to creative_social_contexts`;
        await db`update billing_accounts set financial_hold=true where id=${account}`;
        expect((await get()).status).toBe(503);
        await db`update billing_accounts set financial_hold=false where id=${account}`;
        await db`update creative_social_health set worker_checked_at=now()-interval '5 min'`;
        expect((await get()).status).toBe(503);
        await runSocialBatch(serviceCapabilityForCli("creative.jobs.run"));
        expect((await get()).status).toBe(200);
        await db`delete from brand_social_defaults`;
        await blocked();
        await db`update creative_social_permissions set can_generate=false, version=version+1`;
        expect((await get()).status).toBe(403);
        expect(transport).not.toHaveBeenCalled();
        expect(await db`select id from billing_quotes`).toHaveLength(0);
        expect(await db`select id from billing_operations`).toHaveLength(0);
      });
    },
    60000,
  );
}

// Shared native journey for Q and QR. Keep pricing, worker and settlement on
// their actual production implementations. No provider or browser credentials.
export async function workflow(
  db: Sql,
  t: Awaited<ReturnType<typeof tenant>>,
  transport: ReturnType<typeof vi.fn<typeof fetch>>,
  mode: "brand_only" | "rag",
  ids: string[] = [],
) {
  const { revisionCommand } = await import(
    "@/modules/creative/social-posts/presentation/revision-commands"
  );
  const { workspaceId, brandId, command, account } = t;
  signIn(t.clerkId);
  const brief = await command("create", "", {
    operationId: randomUUID(),
    fields: {
      platform: t.platform,
      subject: { brandId, productId: null, speakerId: null },
      audience: "makers",
      topic: "work",
      objective: "inspire",
      takeaway: "start small",
    },
  });
  const prep = await command("preparationQuote", brief.id, {
    operationId: randomUUID(),
    briefRevision: brief.revision,
    mode,
    exclusions: [],
    briefProcessing: "allowed",
  });
  const paid = (quote: typeof prep) => ({
    operationId: quote.operationId,
    quoteId: quote.quoteId,
    consent: true,
  });
  const drain = async (operationId: string) => {
    for (let n = 0; n < 9; n++) {
      const { claimed } = await runSocialBatch(
        serviceCapabilityForCli("creative.jobs.run"),
      );
      const result = await command("status", operationId, {}, "GET");
      if (result.phase === "completed") return result;
      expect(claimed, result.phase).toBeGreaterThan(0);
      expect(["queued", "validating", "generating"]).toContain(result.phase);
    }
    throw new Error("Social job exceeded its stage budget");
  };
  if (mode === "rag") transport.mockResolvedValueOnce(response("embed"));
  transport.mockResolvedValueOnce(response("prepare", ids));
  await command("prepare", brief.id, paid(prep));
  await command("prepare", brief.id, paid(prep));
  await drain(prep.operationId);
  const preview = await command("preview", prep.operationId, {});
  expect(preview.examples).toHaveLength(ids.length);
  const sealed = await command("confirm", preview.previewId, {
    operationId: randomUUID(),
    signature: preview.signature,
    confirmed: true,
  });
  const quote = await command("generationQuote", sealed.contextId, {
    operationId: randomUUID(),
  });
  transport.mockResolvedValueOnce(response("generate"));
  for (let i = 0; i < 3; i++)
    transport.mockResolvedValueOnce(response("validate", ids));
  await command("run", "", paid(quote));
  const result = await drain(quote.operationId);
  expect(result.variants).toHaveLength(3);
  expect(Object.values(result.checks)).toEqual(["valid", "valid", "valid"]);
  const { setId } = result;
  const { revisionId, variantId, selection, body } = result.variants[0];
  const revise = (
    action: Parameters<typeof revisionCommand>[0],
    id: string,
    input: object,
  ) =>
    revisionCommand(action)(
      request(action, { workspaceId, operationId: randomUUID(), ...input }),
      { params: Promise.resolve({ id }) },
    );
  const selected = await revise("select", setId, {
    revisionId,
    expectedSelectionVersion: selection.version,
  });
  expect(selected.status).toBe(200);
  const expectedSelectionVersion = (await selected.json()).selection.version;
  const accepted = await revise("accept", revisionId, {
    acknowledgements: [],
    expectedSelectionVersion,
  });
  expect(accepted.status).toBe(200);
  const exportText = () =>
    revise("export", setId, { revisionId, expectedSelectionVersion });
  expect(await (await exportText()).json()).toEqual({ text: body });
  const [credit] =
    await db`select captured::int,reserved::int from billing_credit_lots where account_id=${account}`;
  expect(credit).toMatchObject({ captured: 2, reserved: 0 });

  return { setId, revisionId, variantId, exportText };
}
