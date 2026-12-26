import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { PATCH } from "@/app/api/identity/workspaces/[workspaceId]/preferences/route";
import { POST as initialDraft } from "@/app/api/workspaces/[workspaceId]/creative/variants/route";
import { closeDb, getDb } from "@/lib/db";
import { LANGUAGES } from "@/modules/identity/domain/prefs";
import {
  identityNativeTarget,
  migrateIdentitySchema,
} from "@/modules/identity/infrastructure/identity-native.test-fixture";
import { createCreativeService } from "../application/creative-service";
import {
  createGenerationService,
  generationRequestSchema,
} from "../application/generation-jobs";
import { createScriptService } from "../application/scripts";
import {
  createCreativeCollectionHandlers,
  createCreativeVariantHandler,
} from "../presentation/creative-handlers";
import { createScriptHandlers } from "../presentation/script-handlers";
import { createAppCreativeSql } from "./app-creative-sql";
import { createPostgresGenerationAccess } from "./generation-access";
import { createPostgresCreativeRepository } from "./postgres-creative-repository";
import { createPostgresGenerationRepository } from "./postgres-generation-repository";
import { postgresScriptRepository } from "./postgres-script-repository";
import { sharedCreativeIdentity } from "./shared-identity";

const session = vi.hoisted(() => ({ userId: "", sessionId: "" }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ ...session }),
  currentUser: async () => ({ id: session.userId, emailAddresses: [] }),
}));
const target = identityNativeTarget();
const origin = "https://studio.test";
const schema = `studio_language_${randomUUID().replaceAll("-", "")}`;
function videoCapabilities(options: string[], available = true) {
  return {
    list: async () => [
      { formatKey: "ai", modeKey: "ai:video", available, options, models: [] },
    ],
  };
}
const dependencies = {
  identity: sharedCreativeIdentity,
  service: createCreativeService(
    createPostgresCreativeRepository(),
    videoCapabilities(["language"]),
  ),
};
const creatives = createCreativeCollectionHandlers(dependencies);
const variants = createCreativeVariantHandler(dependencies);
function request(path: string, body: unknown, method = "POST") {
  return new Request(origin + path, {
    method,
    headers: {
      origin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

describe.skipIf(!target)(
  "Studio writing language from saved Identity preferences",
  () => {
    let db: ReturnType<typeof postgres>;
    let created = false;
    let workspace: string, owner: string, member: string, root: string;
    const signIn = (id: string) => {
      session.userId = id;
      session.sessionId = randomUUID();
    };
    beforeAll(async () => {
      if (!target) throw new Error("Missing Identity target");
      db = postgres(target.raw, {
        max: 1,
        prepare: false,
        connection: { search_path: schema, statement_timeout: 15000 },
        onnotice: () => {},
      });
      await target.attest(db);
      await db.unsafe(`CREATE SCHEMA "${schema}"`);
      created = true;
      await migrateIdentitySchema(db, schema);
      const url = new URL(target.raw);
      url.searchParams.set("options", `-c search_path=${schema}`);
      vi.stubEnv("DATABASE_URL", url.toString());
      vi.stubEnv("DATABASE_URL_UNPOOLED", undefined);
      vi.stubEnv("APP_ORIGIN", origin);
      const [app] = await getDb().execute(
        sql`SELECT current_schema() AS namespace`,
      );
      expect(app.namespace).toBe(schema);
    }, 120000);
    afterAll(async () => {
      try {
        await closeDb();
        if (created && target) {
          await target.attest(db);
          await db.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
          expect(
            await db`SELECT to_regnamespace(${schema}) IS NULL AS absent`,
          ).toEqual([{ absent: true }]);
        }
      } finally {
        await db?.end({ timeout: 5 });
        vi.unstubAllEnvs();
      }
    });
    beforeEach(async () => {
      owner = randomUUID();
      member = randomUUID();
      workspace = randomUUID();
      root = `/api/workspaces/${workspace}/creative/creatives`;
      signIn(owner);
      await db.begin(async (tx) => {
        await tx`INSERT INTO users(id,clerk_user_id) VALUES(${owner},${owner}),(${member},${member})`;
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspace},'Studio',${owner})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspace},${owner}),(${workspace},${member})`;
        await tx`INSERT INTO identity_workspace_preferences(workspace_id) VALUES(${workspace})`;
      });
    });
    async function choose(language: string, workspaceVersion = 1) {
      const response = await PATCH(
        request(
          `/api/identity/workspaces/${workspace}/preferences`,
          { workspaceVersion, language },
          "PATCH",
        ),
      );
      expect(response.status).toBe(200);
    }
    async function create(
      modeKey: "image" | "ai:image" | "ai:video" = "image",
    ) {
      const response = await creatives.POST(
        request(root, {
          title: "Test draft",
          formatKey: modeKey === "image" ? "wall-of-text" : "ai",
          modeKey,
        }),
      );
      expect(response.status).toBe(201);
      return (await response.json()).data.creative.id as string;
    }
    function save(creativeId: string, body: unknown) {
      return variants.POST(request(`${root}/${creativeId}/variants`, body), {
        params: Promise.resolve({ creativeId }),
      });
    }
    async function saved(creativeId: string, body: unknown) {
      const response = await save(creativeId, body);
      expect(response.status).toBe(201);
      return (await response.json()).data.variant;
    }
    it("uses a member's accepted preference for new scripts across sessions, retaining the old revision and hash", async () => {
      const id = await create();
      signIn(member);
      await choose("Spanish");
      signIn(owner);
      const first = await saved(id, { script: "Hola" });
      expect(first.input.writingLanguage).toEqual({
        source: "workspace",
        version: 2,
        code: "es",
      });
      await choose("German", 2);
      const second = await saved(id, { script: "Hallo" });
      expect(second.input.writingLanguage).toEqual({
        source: "workspace",
        version: 3,
        code: "de",
      });
      expect(
        await db`SELECT s.language,s.body->>'text' AS text,v.draft_input_hash AS hash FROM creative_scripts s JOIN creative_variants v ON v.script_revision_id=s.id WHERE s.creative_id=${id} ORDER BY s.revision`,
      ).toEqual([
        { language: "es", text: "Hola", hash: first.inputHash },
        { language: "de", text: "Hallo", hash: second.inputHash },
      ]);
    });
    it("retains exact variant script language provenance after the preference changes", async () => {
      const id = await create();
      await choose("French");
      const draft = await saved(id, { script: "Écoutez" });
      await choose("German", 2);
      const handlers = createScriptHandlers({
        identity: sharedCreativeIdentity,
        service: createScriptService(postgresScriptRepository),
      });
      const exact = await handlers.GET(
        new Request(`${origin}${root}/${id}/scripts/${draft.scriptId}`),
        {
          params: Promise.resolve({ creativeId: id, scriptId: draft.scriptId }),
        },
      );
      expect(exact.status).toBe(200);
      expect((await exact.json()).data.script).toMatchObject({
        language: "fr",
        body: "Écoutez",
        writingLanguage: { source: "workspace", code: "fr", version: 2 },
      });
    });
    it("requires a supported override for each unmapped Settings language without blocking unrelated drafts", async () => {
      const id = await create();
      const unsupported = LANGUAGES.filter(
        (name) => !["English", "French", "German", "Spanish"].includes(name),
      );
      expect(unsupported).toHaveLength(12);
      for (const [index, name] of unsupported.entries()) {
        await choose(name, index + 1);
        const response = await save(id, {
          script: "Example",
          language: "workspace",
        });
        expect(response.status, name).toBe(400);
      }
      expect(
        await db`SELECT id FROM creative_variants WHERE creative_id=${id}`,
      ).toEqual([]);
      const blank = await saved(id, { input: {} });
      expect(blank.input.writingLanguage).toBeUndefined();
    });
    it("fails closed for an unsupported default, allows an explicit language and rejects forged provenance", async () => {
      const id = await create();
      await choose("Japanese");
      const denied = await save(id, { script: "Bonjour" });
      expect(denied.status).toBe(400);
      expect((await denied.json()).error.message).toContain("Choose");
      expect(
        (
          await save(id, {
            script: "Bonjour",
            input: {
              writingLanguage: { source: "workspace", version: 2, code: "fr" },
            },
            language: "fr",
          })
        ).status,
      ).toBe(400);
      const explicit = await saved(id, { script: "Bonjour", language: "fr" });
      expect(explicit.input.writingLanguage).toEqual({
        source: "explicit",
        code: "fr",
      });
      expect(
        await db`SELECT language FROM creative_scripts WHERE creative_id=${id}`,
      ).toEqual([{ language: "fr" }]);
      await db`DELETE FROM identity_memberships WHERE workspace_id=${workspace} AND user_id=${member}`;
      signIn(member);
      expect((await save(id, { script: "Denied" })).status).toBe(404);
    });
    it("stores the language of separate script revisions by exact ID and preserves earlier script bodies", async () => {
      const id = await create();
      const handlers = createScriptHandlers({
        identity: sharedCreativeIdentity,
        service: createScriptService(postgresScriptRepository),
      });
      const path = `${root}/${id}/scripts`;
      const saveScript = (
        expectedCreativeVersion: number,
        body: string,
        language?: string,
      ) =>
        handlers.POST(
          request(path, { expectedCreativeVersion, body, language }),
          { params: Promise.resolve({ creativeId: id }) },
        );
      await choose("French");
      const first = await saveScript(1, "Texte", "workspace");
      expect(first.status).toBe(201);
      const { script } = (await first.json()).data;
      expect(script).toMatchObject({
        language: "fr",
        body: "Texte",
        writingLanguage: { source: "workspace", version: 2, code: "fr" },
      });
      await choose("Thai", 2);
      expect((await saveScript(2, "Denied")).status).toBe(400);
      expect((await saveScript(1, "Stale", "de")).status).toBe(409);
      const second = await saveScript(2, "Text", "de");
      expect(second.status).toBe(201);
      expect((await second.json()).data.script).toMatchObject({
        language: "de",
        revision: 2,
        writingLanguage: { source: "explicit", code: "de" },
      });
      signIn(member);
      const exact = await handlers.GET(
        new Request(`${origin}${path}/${script.id}`),
        { params: Promise.resolve({ creativeId: id, scriptId: script.id }) },
      );
      expect(exact.status).toBe(200);
      expect((await exact.json()).data.script).toEqual(script);
    });
    function resolveInput(
      creativeId: string,
      variantId: string,
      operation: "image" | "video",
      language?: string,
    ) {
      const access = createPostgresGenerationAccess(createAppCreativeSql());
      return sharedCreativeIdentity.withWorkspaceMutation(
        request(root, {}),
        "member",
        (principal, tx) =>
          access.resolveAndAuthorize({
            tx,
            actorId: principal.actorId,
            workspaceId: principal.workspaceId,
            request: generationRequestSchema.parse({
              creativeId,
              variantId,
              operation,
              formatKey: "ai",
              modeKey: `ai:${operation}`,
              model:
                operation === "video"
                  ? "replicate-video"
                  : "openai-brand-image",
              prompt: "Bonjour",
              options: language ? { language } : {},
            }),
          }),
      );
    }
    it("uses the configured video default only on the enabled parent mode and keeps script-only language out of generation options", async () => {
      const videoId = await create("ai:video");
      const imageId = await create("ai:image");
      const saveWithVideoOptions = async (
        creativeId: string,
        options: string[],
        body: unknown,
      ) => {
        const handler = createCreativeVariantHandler({
          identity: sharedCreativeIdentity,
          service: createCreativeService(
            createPostgresCreativeRepository(),
            videoCapabilities(options),
          ),
        });
        return handler.POST(request(`${root}/${creativeId}/variants`, body), {
          params: Promise.resolve({ creativeId }),
        });
      };
      const omitted = { input: { modeKey: "ai:image", prompt: "Bonjour" } };
      await choose("French");
      const enabled = await saveWithVideoOptions(
        videoId,
        ["language"],
        omitted,
      );
      expect(enabled.status).toBe(201);
      expect((await enabled.json()).data.variant.input).toMatchObject({
        options: { language: "fr" },
        writingLanguage: { source: "workspace", version: 2, code: "fr" },
      });
      const scriptOnly = await saveWithVideoOptions(imageId, ["language"], {
        script: "Bonjour",
        input: { modeKey: "ai:video" },
      });
      expect(scriptOnly.status).toBe(201);
      const scriptDraft = (await scriptOnly.json()).data.variant;
      expect(scriptDraft.input.writingLanguage).toMatchObject({ code: "fr" });
      expect(scriptDraft.input.options).toBeUndefined();
      await expect(
        resolveInput(imageId, scriptDraft.id, "image"),
      ).resolves.toMatchObject({
        canonicalInput: { options: {} },
        authorizedSources: { script: { language: "fr" } },
      });
      await choose("Japanese", 2);
      expect(
        (await saveWithVideoOptions(videoId, ["language"], omitted)).status,
      ).toBe(400);
      const noControl = await saveWithVideoOptions(
        videoId,
        ["durationSeconds"],
        omitted,
      );
      expect(noControl.status).toBe(201);
      const plainVideo = (await noControl.json()).data.variant;
      expect(plainVideo.input).toEqual(omitted.input);
      await expect(
        resolveInput(videoId, plainVideo.id, "video"),
      ).resolves.toMatchObject({ canonicalInput: { options: {} } });
      const exempt = await saveWithVideoOptions(imageId, ["language"], {
        input: { modeKey: "ai:video" },
      });
      expect(exempt.status).toBe(201);
      expect(
        (await exempt.json()).data.variant.input.writingLanguage,
      ).toBeUndefined();
    });
    it.each([
      { options: ["durationSeconds"], available: true },
      { options: ["language"], available: false },
    ])(
      "keeps a top-level script choice off video generation options when the adapter cannot accept it ($available, $options)",
      async ({ options, available }) => {
        const creativeId = await create("ai:video");
        const handler = createCreativeVariantHandler({
          identity: sharedCreativeIdentity,
          service: createCreativeService(
            createPostgresCreativeRepository(),
            videoCapabilities(options, available),
          ),
        });
        const write = (draftOptions: Record<string, unknown>) =>
          handler.POST(
            request(`${root}/${creativeId}/variants`, {
              language: "fr",
              script: "Bonjour",
              input: { options: draftOptions },
            }),
            { params: Promise.resolve({ creativeId }) },
          );
        const response = await write({ durationSeconds: 15 });
        expect(response.status).toBe(201);
        const { variant } = (await response.json()).data;
        expect(variant.input.options).toEqual({ durationSeconds: 15 });
        expect(variant.input.writingLanguage).toEqual({
          source: "explicit",
          code: "fr",
        });
        await expect(
          resolveInput(creativeId, variant.id, "video"),
        ).resolves.toMatchObject({
          canonicalInput: { options: {} },
          authorizedSources: { script: { language: "fr" } },
        });
        expect((await write({ language: "fr" })).status).toBe(400);
        expect(
          await db`SELECT id FROM creative_variants WHERE creative_id=${creativeId}`,
        ).toEqual([{ id: variant.id }]);
      },
    );
    it("rolls back the first draft and audits on an unsupported workspace default and accepts an override once", async () => {
      await choose("Japanese");
      const start = (language: string, input: Record<string, unknown> = {}) =>
        initialDraft(
          request(`/api/workspaces/${workspace}/creative/variants`, {
            creative: {
              title: "First draft",
              formatKey: "wall-of-text",
              modeKey: "image",
            },
            script: "Bonjour",
            language,
            input,
          }),
        );
      const state = async () =>
        (
          await db`SELECT
        (SELECT count(*)::int FROM creative_creatives WHERE workspace_id=${workspace}) AS parents,
        (SELECT count(*)::int FROM creative_variants WHERE workspace_id=${workspace}) AS variants,
        (SELECT count(*)::int FROM creative_scripts WHERE workspace_id=${workspace}) AS scripts,
        (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${workspace} AND target_type IN ('creative','variant')) AS audits`
        )[0];
      const denied = await start("workspace");
      expect(denied.status).toBe(400);
      expect((await denied.json()).error.message).toContain("Choose");
      expect(
        (await start("fr", { writingLanguage: { code: "fr" } })).status,
      ).toBe(400);
      expect(await state()).toEqual({
        parents: 0,
        variants: 0,
        scripts: 0,
        audits: 0,
      });
      await db`DELETE FROM identity_memberships WHERE workspace_id=${workspace} AND user_id=${member}`;
      signIn(member);
      expect((await start("fr")).status).toBe(404);
      signIn(owner);
      const accepted = await start("fr");
      expect(accepted.status).toBe(201);
      const { creative, variant } = (await accepted.json()).data;
      expect(variant.creativeId).toBe(creative.id);
      expect(variant.input.writingLanguage).toEqual({
        source: "explicit",
        code: "fr",
      });
      expect(await state()).toEqual({
        parents: 1,
        variants: 1,
        scripts: 1,
        audits: 2,
      });
    });
    it("binds a top-level AI video language to quotes even without a nested option", async () => {
      const id = await create("ai:video");
      await choose("French");
      const draft = await saved(id, {
        language: "workspace",
        input: { prompt: "Bonjour", options: { durationSeconds: 15 } },
      });
      await choose("German", 2);
      const resolve = (language?: string) =>
        resolveInput(id, draft.id, "video", language);
      await expect(resolve("de")).rejects.toThrow(/language/);
      await expect(resolve()).rejects.toThrow(/language/);
      await expect(resolve("fr")).resolves.toMatchObject({
        canonicalInput: { options: { language: "fr" } },
      });
      expect(draft.input.options).toEqual({
        language: "fr",
        durationSeconds: 15,
      });
    });
    it("binds the AI video quote input to the saved language even after a preference change", async () => {
      const id = await create("ai:video");
      await choose("French");
      const input = { prompt: "Bonjour", options: { language: "workspace" } };
      const draft = await saved(id, { input, language: "workspace" });
      expect(draft.input.options).toEqual({ language: "fr" });
      expect(draft.input.writingLanguage).toEqual({
        source: "workspace",
        version: 2,
        code: "fr",
      });
      await choose("German", 2);
      // Exercise ordinary approval and replay with in-memory capabilities and
      // Billing only. No provider, worker or real reservation is configured.
      const storage = createAppCreativeSql();
      const reserveForApproval = vi.fn(async () => ({
        status: "reserved" as const,
        reservationId: "test-approval",
      }));
      const service = createGenerationService({
        repository: createPostgresGenerationRepository(storage),
        access: createPostgresGenerationAccess(storage),
        capabilities: {
          resolve: async () => ({ enabled: true, version: "test-video-v1" }),
        },
        billing: {
          quote: async () => ({
            quoteId: "test-quote",
            price: { credits: 1 },
            expiresAt: new Date(Date.now() + 60000),
          }),
          reserveForApproval,
          reserve: vi.fn(),
          capture: vi.fn(),
          release: vi.fn(),
          lookup: vi.fn(),
        },
      });
      const resolve = (language?: string) =>
        sharedCreativeIdentity.withWorkspaceMutation(
          request(root, {}),
          "member",
          async (principal, tx) => {
            const prepared = await service.prepareQuote({
              tx,
              actorId: principal.actorId,
              workspaceId: principal.workspaceId,
              request: generationRequestSchema.parse({
                creativeId: id,
                variantId: draft.id,
                operation: "video",
                formatKey: "ai",
                modeKey: "ai:video",
                model: "replicate-video",
                prompt: input.prompt,
                options: { language },
              }),
            });
            const issued = await service.issueQuote(prepared, tx);
            return service.persistQuote(tx, issued);
          },
        );
      await expect(resolve("en")).rejects.toThrow(/language/);
      await expect(resolve()).rejects.toThrow(/language/);
      expect((await save(id, { input, language: "de" })).status).toBe(400);
      const { quoteId } = await resolve("fr");
      if (!quoteId) throw new Error("Expected a persisted quote");
      const approve = () =>
        sharedCreativeIdentity.withWorkspaceMutation(
          request(root, {}),
          "member",
          (principal, tx) =>
            service.approve({
              tx,
              actorId: principal.actorId,
              workspaceId: principal.workspaceId,
              quoteId,
              approved: true,
              idempotencyKey: "test-approval-key",
            }),
        );
      const job = await approve();
      const snapshots = () =>
        db`SELECT j.input_hash, j.input_snapshot,v.submitted_input FROM creative_jobs j JOIN creative_variants v ON j.workspace_id=v.workspace_id AND j.input_snapshot->>'variantId'=v.id::text WHERE j.workspace_id=${workspace} AND j.quote_id=${quoteId}`;
      const frozen = await snapshots();
      expect(frozen).toHaveLength(1);
      expect(frozen[0].input_snapshot).toMatchObject({
        options: { language: "fr" },
        variantInputHash: draft.inputHash,
      });
      expect(frozen[0].submitted_input).toEqual(frozen[0].input_snapshot);
      await choose("English", 3);
      await expect(approve()).resolves.toEqual({ ...job, reused: true });
      expect(reserveForApproval).toHaveBeenCalledTimes(1);
      expect(await snapshots()).toEqual(frozen);
      const english = await saved(id, { input, language: "workspace" });
      expect(english.input.options).toEqual({ language: "en" });
      expect(english.input.writingLanguage).toEqual({
        source: "workspace",
        version: 4,
        code: "en",
      });
    });
  },
);
