#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { produceReadyVideo } from "./produce-ready-video.mjs";

const SCRIPT = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SCRIPT), "../../../..");
const CONTROL = path.join(path.dirname(SCRIPT), "control.py");
const appRequire = createRequire(path.join(ROOT, "apps/web/package.json"));
const YOUTUBE_SCOPE = "https://www.googleapis.com/auth/youtube.upload";
const YOUTUBE_READ_SCOPE = "https://www.googleapis.com/auth/youtube.readonly";
const FIXTURE_KEY_ID_PREFIX = "slowlane-verify-fixture-";
const FIXTURE_KEY_ID = "slowlane-verify-fixture-v1";
const FIXTURE_KEY_BASE64 = "WlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlo=";

function fail(message) {
  throw new Error(message);
}

function isUuid(value) {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
}

function assertCommandOk(result, label) {
  if (result.error || result.status !== 0) fail(`${label} failed.`);
}

async function attestRun(manifestPath) {
  if (!path.isAbsolute(manifestPath)) fail("run.json path must be absolute.");
  const manifestReal = await realpath(manifestPath);
  const manifest = JSON.parse(await readFile(manifestReal, "utf8"));
  if (manifest.cleaned) fail("The isolated run is already cleaned.");
  if (
    !Number.isSafeInteger(manifest.pid) ||
    manifest.pid < 1 ||
    typeof manifest.started !== "string" ||
    !manifest.started.trim()
  )
    fail("The manifest lacks its recorded Next process identity.");
  if (
    !Number.isSafeInteger(manifest.port) ||
    manifest.port < 1 ||
    manifest.port > 65535 ||
    !Number.isSafeInteger(manifest.migrations) ||
    manifest.migrations < 1
  )
    fail("The manifest lacks its recorded web port or migration count.");
  if (
    typeof manifest.scratch !== "string" ||
    !path.isAbsolute(manifest.scratch) ||
    typeof manifest.pgbin !== "string" ||
    !path.isAbsolute(manifest.pgbin)
  )
    fail("The manifest lacks absolute scratch or PostgreSQL binary paths.");

  const scratch = await realpath(manifest.scratch);
  const pgData = await realpath(path.join(scratch, "pg"));
  const postgresPidPath = path.join(pgData, "postmaster.pid");
  const pidFile = (await readFile(postgresPidPath, "utf8"))
    .trimEnd()
    .split("\n");
  const databaseUrl = new URL(manifest.database);
  const urlPort = Number(databaseUrl.port);
  const pidDataDir = pidFile[1]
    ? await realpath(pidFile[1]).catch(() => "")
    : "";
  const pidSocketDir = pidFile[4]
    ? await realpath(pidFile[4]).catch(() => "")
    : "";
  if (
    !new Set(["postgres:", "postgresql:"]).has(databaseUrl.protocol) ||
    databaseUrl.hostname !== "127.0.0.1" ||
    databaseUrl.pathname !== "/slowlane_verify" ||
    databaseUrl.search ||
    databaseUrl.hash ||
    !urlPort ||
    !Number.isSafeInteger(urlPort) ||
    urlPort < 1 ||
    urlPort > 65535 ||
    pidDataDir !== pgData ||
    Number(pidFile[0]) < 1 ||
    Number(pidFile[3]) !== urlPort ||
    pidSocketDir !== scratch
  )
    fail(
      "The database URL or PostgreSQL process file is outside the recorded scratch instance.",
    );
  if (databaseUrl.username !== (process.env.USER ?? ""))
    fail("The database URL user does not match the local launcher identity.");

  const pgStatus = run(path.join(manifest.pgbin, "pg_ctl"), [
    "status",
    "-D",
    pgData,
  ]);
  if (
    pgStatus.status !== 0 ||
    !/server is running/i.test(pgStatus.stdout + pgStatus.stderr)
  )
    fail("The manifest-owned PostgreSQL server is not running.");

  // The launcher's doctor proves the app and migrations are the run named by this manifest.
  // It only contacts the manifest's loopback URL and writes doctor.json next to the evidence.
  execFileSync("python3", [CONTROL, "doctor", manifestReal], {
    cwd: ROOT,
    stdio: "ignore",
  });

  const postgres = (await import(pathToFileURL(appRequire.resolve("postgres"))))
    .default;
  const client = postgres(manifest.database, {
    max: 1,
    connect_timeout: 4,
    idle_timeout: 2,
    onnotice: () => {},
    connection: { statement_timeout: 15000, lock_timeout: 5000 },
  });
  try {
    const [identity] = await client.unsafe(`
      select current_database() as database_name, current_user,
        host(inet_server_addr()) as server_addr, inet_server_port() as server_port,
        current_setting('data_directory') as data_directory,
        pg_postmaster_start_time() as started_at
    `);
    const sqlDataDir = identity?.data_directory
      ? await realpath(identity.data_directory).catch(() => "")
      : "";
    if (
      identity?.database_name !== "slowlane_verify" ||
      identity.current_user !== decodeURIComponent(databaseUrl.username) ||
      identity.server_addr !== "127.0.0.1" ||
      identity.server_port !== urlPort ||
      sqlDataDir !== pgData
    )
      fail("Connected PostgreSQL identity does not match the run manifest.");
  } catch (error) {
    await client.end({ timeout: 2 });
    throw error;
  }
  return { manifest, manifestPath: manifestReal, scratch, pgData, client };
}

async function makeSyntheticMp4(outputPath, durationSeconds = 1.2) {
  await mkdir(path.dirname(outputPath), { recursive: true });
  const result = run("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `color=c=0x274C77:s=320x568:r=24:d=${durationSeconds}`,
    "-an",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    "-f",
    "mp4",
    outputPath,
  ]);
  assertCommandOk(result, "Synthetic MP4 encoder");
  const bytes = await readFile(outputPath);
  if (bytes.byteLength < 512 || bytes.toString("ascii", 4, 8) !== "ftyp")
    fail("The generated synthetic MP4 failed its container signature check.");
  return bytes;
}

async function loadProductionHelpers() {
  const [
    { hashCreativeInput },
    secrets,
    schemaModule,
    drizzleModule,
    drizzleCore,
  ] = await Promise.all([
    import(
      pathToFileURL(
        path.join(
          ROOT,
          "apps/web/src/modules/creative/application/creative-service.ts",
        ),
      )
    ),
    import(
      pathToFileURL(
        path.join(
          ROOT,
          "apps/web/src/modules/publishing/infrastructure/secrets.ts",
        ),
      )
    ),
    import(pathToFileURL(path.join(ROOT, "apps/web/src/lib/db/schema.ts"))),
    import(pathToFileURL(appRequire.resolve("drizzle-orm/postgres-js"))),
    import(pathToFileURL(appRequire.resolve("drizzle-orm"))),
  ]);
  const { createBillingConsumerRuntime } = await import(
    pathToFileURL(
      path.join(
        ROOT,
        "apps/web/src/modules/billing/infrastructure/consumer-runtime.ts",
      ),
    )
  );
  const drizzle = drizzleModule.drizzle ?? drizzleModule.default?.drizzle;
  const sql = drizzleCore.sql ?? drizzleCore.default?.sql;
  if (typeof drizzle !== "function" || typeof sql !== "function")
    fail(
      "PostgreSQL Drizzle imports could not be resolved from the app package.",
    );
  return {
    hashCreativeInput,
    createDurableCredentialVault: secrets.createDurableCredentialVault,
    publishingKeyringFromEnvironment: secrets.publishingKeyringFromEnvironment,
    schema: schemaModule,
    drizzle,
    sql,
    createBillingConsumerRuntime,
  };
}

function assertSyntheticRuntimeConfig(
  keyring,
  appOrigin,
  controlledInstagram = false,
) {
  const activeId = process.env.PUBLISHING_KEYRING_ACTIVE_ID;
  let configuredKeys;
  try {
    configuredKeys = JSON.parse(process.env.PUBLISHING_KEYRING_KEYS ?? "null");
  } catch {
    configuredKeys = null;
  }
  if (
    !activeId?.startsWith(FIXTURE_KEY_ID_PREFIX) ||
    !keyring ||
    activeId !== FIXTURE_KEY_ID ||
    !configuredKeys ||
    typeof configuredKeys !== "object" ||
    Array.isArray(configuredKeys) ||
    Object.keys(configuredKeys).length !== 1 ||
    configuredKeys[FIXTURE_KEY_ID] !== FIXTURE_KEY_BASE64 ||
    (!controlledInstagram &&
      (process.env.GOOGLE_CLIENT_ID !== "slowlane-fixture-client-id" ||
        process.env.GOOGLE_CLIENT_SECRET !==
          "slowlane-fixture-client-secret")) ||
    process.env.APP_ORIGIN !== appOrigin ||
    process.env.CREATIVE_MEDIA_STORAGE_PROVIDER !== "r2" ||
    process.env.CREATIVE_MEDIA_R2_BUCKET !== "slowlane-verify-fixture" ||
    process.env.CREATIVE_MEDIA_R2_ACCOUNT_ID !== "0".repeat(32) ||
    process.env.CREATIVE_MEDIA_SESSION_SECRET !==
      "slowlane-fixture-session-secret-0123456789" ||
    process.env.CREATIVE_MEDIA_R2_ACCESS_KEY_ID !== "slowlane-fixture-access" ||
    process.env.CREATIVE_MEDIA_R2_SECRET_ACCESS_KEY !==
      "slowlane-fixture-secret"
  )
    fail(
      "Synthetic YouTube/keyring runtime configuration is missing or not fixture-scoped.",
    );
}

async function seedFixtures(run, workspaceId) {
  const { manifest, manifestPath, scratch, client } = run;
  const controlledInstagram =
    manifest.controlled_meta_transport?.enabled === true;
  if (
    controlledInstagram &&
    (manifest.controlled_meta_transport.forbids_publication !== true ||
      manifest.publishing_factory_scope?.worker_started !== false)
  )
    fail(
      "Controlled Instagram setup requires an attested no-publication instance.",
    );
  const {
    hashCreativeInput,
    createDurableCredentialVault,
    publishingKeyringFromEnvironment,
    drizzle,
    sql,
    createBillingConsumerRuntime,
  } = await loadProductionHelpers();
  const keyring = publishingKeyringFromEnvironment();
  assertSyntheticRuntimeConfig(keyring, manifest.url, controlledInstagram);

  const workspaceRows = await client.unsafe(
    `
    select w.id::text as workspace_id, w.owner_user_id::text as actor_id
      from identity_workspaces w join users u on u.id=w.owner_user_id
     where w.id=$1::uuid
  `,
    [workspaceId],
  );
  const workspace = workspaceRows[0];
  if (!workspace)
    fail(
      "The requested UI-created workspace or its owner user does not exist.",
    );
  const actorId = workspace.actor_id;

  const baseline = await client.unsafe(
    `
    select
      (select count(*)::int from publishing_accounts where workspace_id::text=$1::text) as accounts,
      (select count(*)::int from creative_creatives where workspace_id::text=$1::text) as creatives,
      (select count(*)::int from creative_media where workspace_id::text=$1::text) as media,
      (select count(*)::int from billing_workspace_links where workspace_id::text=$1::text and state='active') as billing_links
  `,
    [workspaceId],
  );
  const before = baseline[0];
  if (before.accounts || before.media || before.billing_links)
    fail(
      "The workspace already has producer or publishing baseline rows; refusing to append duplicate fixtures.",
    );

  const accountId = randomUUID();
  const providerSubject = `slowlane.synthetic.youtube.${randomUUID()}`;
  const subjectRef = accountId;
  const creativeId = randomUUID();
  const variantId = randomUUID();
  const mediaId = randomUUID();
  const annotationRevisionId = randomUUID();
  const assetVersion = 1;
  const title = `Synthetic producer output ${creativeId.slice(0, 8)}`;
  const mediaPath = path.join(
    scratch,
    "producer-fixtures",
    workspaceId,
    `${mediaId}.mp4`,
  );
  const bytes = await makeSyntheticMp4(
    mediaPath,
    controlledInstagram ? 3.2 : 1.2,
  );
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const input = {
    creativeId,
    variantId,
    title,
    operation: "video",
    prompt:
      "Synthetic external producer fixture; no provider generated this asset.",
    output: {
      width: 320,
      height: 568,
      durationMs: controlledInstagram ? 3200 : 1200,
      mime: "video/mp4",
    },
  };
  const inputHash = hashCreativeInput(input);
  const db = drizzle(client);
  const sessionVerifier = await import("./producer-clerk-session.mjs");
  const originalToken = process.env.VERIFY_PRODUCER_SESSION_TOKEN;
  const originalOrigin = process.env.APP_ORIGIN;
  const tokenParts = originalToken?.split(".");
  if (tokenParts?.length !== 3 || !tokenParts[2])
    fail("The browser did not supply a Clerk session JWT.");
  const requireRejection = async () => {
    let rejected = false;
    try {
      await sessionVerifier.auth();
    } catch {
      rejected = true;
    }
    if (!rejected) fail("Clerk accepted an invalid producer setup principal.");
  };
  try {
    tokenParts[2] = `${tokenParts[2][0] === "A" ? "B" : "A"}${tokenParts[2].slice(1)}`;
    process.env.VERIFY_PRODUCER_SESSION_TOKEN = tokenParts.join(".");
    await requireRejection();
    process.env.VERIFY_PRODUCER_SESSION_TOKEN = originalToken;
    const wrongOrigin = new URL(originalOrigin);
    wrongOrigin.port = wrongOrigin.port === "65534" ? "65533" : "65534";
    process.env.APP_ORIGIN = wrongOrigin.origin;
    await requireRejection();
  } finally {
    process.env.VERIFY_PRODUCER_SESSION_TOKEN = originalToken;
    process.env.APP_ORIGIN = originalOrigin;
  }
  const { requireActor } = await import(
    pathToFileURL(path.join(ROOT, "apps/web/src/lib/auth/actor.ts"))
  );
  const actor = await requireActor();
  if (actor.userId !== actorId)
    fail("The real browser session is not this workspace's owner.");
  const billingRuntime = createBillingConsumerRuntime({
    identityServices: { actor: async () => actor },
  });
  const vault = createDurableCredentialVault(keyring, {
    activeKeyId: process.env.PUBLISHING_KEYRING_ACTIVE_ID,
  });
  const youtubeScopes = [YOUTUBE_SCOPE, YOUTUBE_READ_SCOPE];
  const accessToken = `synthetic-youtube-token-${randomUUID()}`;
  const refreshToken = `synthetic-youtube-refresh-${randomUUID()}`;
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  let credentialId = null;
  let billingAccountId;
  await db.transaction(async (tx) => {
    if (!controlledInstagram) {
      const stored = await vault.store(
        tx,
        {
          workspaceId,
          provider: "youtube",
          purpose: "publishing",
          subjectRef,
        },
        {
          accessToken,
          refreshToken,
          scopes: youtubeScopes,
          expiresAt,
        },
        { actorUserId: actorId, actorKind: "user" },
      );
      credentialId = stored.credentialRef;
      const verifiedCredential = await vault.load(
        tx,
        {
          workspaceId,
          provider: "youtube",
          purpose: "publishing",
          subjectRef,
        },
        credentialId,
        { actorUserId: actorId, actorKind: "user" },
      );
      if (
        !verifiedCredential ||
        verifiedCredential.keyId !== process.env.PUBLISHING_KEYRING_ACTIVE_ID ||
        verifiedCredential.payload.accessToken !== accessToken ||
        verifiedCredential.payload.refreshToken !== refreshToken ||
        verifiedCredential.payload.scopes.length !== youtubeScopes.length ||
        !youtubeScopes.every(
          (scope, index) => verifiedCredential.payload.scopes[index] === scope,
        ) ||
        Date.parse(verifiedCredential.payload.expiresAt ?? "") <= Date.now()
      )
        fail(
          "The encrypted fixture credential did not round-trip through the production vault.",
        );

      await tx.execute(sql`
        insert into publishing_accounts
          (workspace_id,id,provider,provider_subject,display_name,handle,status,
           granted_scopes,mode_capabilities,credential_id)
        values (${workspaceId}::uuid,${accountId}::uuid,'youtube',${providerSubject},
          'Synthetic YouTube channel','@slowlane-fixture','connected',
          ARRAY[${YOUTUBE_SCOPE},${YOUTUBE_READ_SCOPE}]::text[],${JSON.stringify({ youtube_shorts: true })}::jsonb,
          ${credentialId}::uuid)
      `);
    }

    const accountRows = await tx.execute(sql`
      insert into billing_accounts(owner_actor_id,state,financial_hold)
      values (${actorId},'active',false) returning id
    `);
    const account = Array.from(accountRows)[0];
    billingAccountId = account.id;
    const catalogVersion = `slowlane-fixture-${workspaceId}`;
    const catalogSnapshot = {
      features: { publishing: true, creative_generation: true },
      caps: { social_connections: 5 },
      generationActions: {
        "creative.video": {
          feature: "creative_generation",
          units: "7",
          inputSchema: {
            type: "object",
            properties: {
              inputHash: { type: "string", minLength: 64, maxLength: 64 },
              capabilityVersion: {
                type: "string",
                minLength: 1,
                maxLength: 80,
              },
              operation: { type: "string", minLength: 1, maxLength: 80 },
            },
            required: ["inputHash", "capabilityVersion", "operation"],
            additionalProperties: false,
          },
          outputPolicy: { mode: "fixed", outputCount: 1 },
        },
      },
    };
    await tx.execute(sql`
      insert into billing_workspace_links(account_id,workspace_id,ownership_version,state)
      values (${billingAccountId},${workspaceId},${actorId},'active')
    `);
    await tx.execute(sql`
      insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at)
      values (${catalogVersion},${JSON.stringify(catalogSnapshot)}::jsonb,
        ${hashCreativeInput(catalogSnapshot)},'synthetic-producer-fixture',now(),now())
    `);
    await tx.execute(sql`
      insert into billing_subscriptions(account_id,provider,status,catalog_version,plan_key,
        paid_period_start,paid_period_end,cancel_at_end)
      values (${billingAccountId},'synthetic_fixture','active',${catalogVersion},
        'synthetic_publishing_baseline',now()-interval '1 minute',now()+interval '30 days',false)
    `);

    await tx.execute(sql`
      insert into creative_creatives(workspace_id,id,created_by,updated_by,title,format_key,mode_key,origin)
      values (${workspaceId}::uuid,${creativeId}::uuid,${actorId}::uuid,${actorId}::uuid,
        ${title},'ai','ai:video',${JSON.stringify({ source: "synthetic_external_producer_fixture" })}::jsonb)
    `);
    await tx.execute(sql`
      insert into creative_variants(workspace_id,id,creative_id,created_by,lifecycle,
        draft_input,draft_input_hash,version)
      values (${workspaceId}::uuid,${variantId}::uuid,${creativeId}::uuid,${actorId}::uuid,'draft',
        ${JSON.stringify(input)}::jsonb,${inputHash},${assetVersion})
    `);
    await tx.execute(sql`
      insert into creative_annotation_revisions(workspace_id,id,variant_id,revision,caption,edited_by)
      values (${workspaceId}::uuid,${annotationRevisionId}::uuid,${variantId}::uuid,1,
        ${controlledInstagram ? "Synthetic producer fixture for scheduling verification. #existing" : "Synthetic producer fixture for scheduling verification."},${actorId}::uuid)
    `);
    await tx.execute(sql`
      insert into creative_annotation_heads(workspace_id,variant_id,revision_id,version)
      values (${workspaceId}::uuid,${variantId}::uuid,${annotationRevisionId}::uuid,1)
    `);
    await tx.execute(sql`
      insert into billing_credit_lots(account_id,origin_kind,origin_key,grant_period,units,available,reserved,captured,expired,revoked)
      values (${billingAccountId},'synthetic_fixture',${`fixture:${billingAccountId}`},'isolated-fixture',100,100,0,0,0,0)
    `);

    if (!controlledInstagram) {
      const { listPlanningOrganicAccountsInTransaction } = await import(
        pathToFileURL(
          path.join(ROOT, "apps/web/src/modules/publishing/composition.ts"),
        )
      );
      const connected = await listPlanningOrganicAccountsInTransaction(
        tx,
        actor,
        workspaceId,
      );
      if (
        !connected.items.some(
          (item) =>
            item.id === accountId &&
            item.connected &&
            item.usable &&
            item.version,
        )
      )
        fail(
          "Production Publishing rejected the fixture account capability or credential binding.",
        );
    }

    const entitlement = await billingRuntime.publishing.requireEntitlement(tx, {
      kind: "identity",
      actor,
      workspaceId,
    });
    if (entitlement.decision !== "allowed" || BigInt(entitlement.cap) < 1n)
      fail(
        "The production publishing entitlement boundary rejected the synthetic Billing baseline.",
      );
  });

  const production = await produceReadyVideo({
    root: ROOT,
    database: db,
    actor,
    workspaceId,
    creativeId,
    variantId,
    bytes,
    filepath: mediaPath,
    objectManifestPath: path.join(scratch, "producer-r2-objects.json"),
    ...(controlledInstagram
      ? {
          subscriptionDiagnostic: {
            manifestPath,
            outputPath: path.join(
              path.dirname(manifestPath),
              "producer-paid-quote-diagnostic.json",
            ),
          },
        }
      : {}),
  });
  const { object } = production;
  const generationJobId = production.jobId;
  const readyMediaId = object.assetId;
  const objectKey = object.objectKey;
  const storageVersion = object.objectVersion;
  const [persisted] = await client.unsafe(
    `SELECT version,source_job_id,status,quota_state,checksum_sha256,byte_size::text,duration_ms,width,height
    FROM creative_media WHERE workspace_id=$1::uuid AND id=$2::uuid`,
    [workspaceId, readyMediaId],
  );
  if (
    !persisted ||
    persisted.source_job_id !== generationJobId ||
    persisted.status !== "ready" ||
    persisted.quota_state !== "committed" ||
    persisted.checksum_sha256 !== checksum ||
    Number(persisted.byte_size) !== bytes.byteLength
  )
    fail(
      "The genuine producer did not persist its original allocated immutable output.",
    );
  if (
    controlledInstagram &&
    !(persisted.duration_ms >= 3000 && persisted.duration_ms <= 180000)
  )
    fail(
      "The controlled Instagram parent must have an actual decoded duration from3 to180seconds.",
    );

  return {
    status: "seeded",
    createdAt: new Date().toISOString(),
    workspaceId,
    actorId,
    sessionVerification: {
      invalidSignatureRejected: true,
      wrongAuthorizedPartyRejected: true,
      realClerkBackendSessionVerified: true,
      productionRequireActorMinted: true,
      noSessionTokenRetained: true,
    },
    accountId: controlledInstagram ? null : accountId,
    credentialId,
    creativeId,
    variantId,
    mediaId: readyMediaId,
    assetVersion: Number(persisted.version),
    storageVersion,
    title,
    filepath: mediaPath,
    generationJobId,
    annotationRevisionId,
    syntheticBillingAccountId: billingAccountId,
    billingBaseline:
      "synthetic external approved paid entitlement used by production publishing.requireEntitlement",
    media: {
      objectKey,
      filepath: mediaPath,
      mime: "video/mp4",
      byteSize: bytes.byteLength,
      checksumSha256: checksum,
      version: storageVersion,
      browserInterceptHost: `${"0".repeat(32)}.r2.cloudflarestorage.com`,
    },
    production,
    producerBoundary: {
      identity: production.identity,
      setupSteps: [
        controlledInstagram
          ? "No social account or credential was seeded. Instagram connection must be created through the real owner UI with controlled external Meta consent/HTTP. The source caption contains #existing before generation."
          : "Created a disposable, correctly encrypted YouTube credential bound to this workspace, account subject, current fixture keyring, synthetic YouTube upload and read grants, and future expiry.",
        "Seeded a disclosed synthetic paid Billing/catalog/100-credit-lot baseline for standalone external-producer setup; this does not prove free-pilot generation admission or production pricing.",
        "Ran actual Creative quote/approve/runner, original credit settlement, real Pilot storage.bytes hold/capture and immutable output receipts with controlled Replicate/R2 transports and locally decoded MP4; no ready/output/job/allocation rows are fabricated.",
      ],
      unverified:
        "These are synthetic external producer outputs. No real YouTube OAuth, purchase, provider generation, or object-store upload occurred. The authenticated browser journey must create campaign/planning/review/approval and publishing placement/snapshot/review/job records through the UI.",
    },
    isolation: {
      database: "slowlane_verify",
      loopback: "127.0.0.1",
      processId: manifest.pid,
      scratch: manifest.scratch,
      manifest: manifestPath,
    },
  };
}

async function main() {
  const [, , manifestPath, workspaceId] = process.argv;
  if (process.argv.length !== 4 || !manifestPath || !workspaceId)
    fail(
      "Usage: seed-producer-fixtures.mjs /absolute/path/run.json <ui-created-workspace-uuid>",
    );
  if (!isUuid(workspaceId))
    fail("Workspace ID must be a UUID from the UI-created workspace.");
  const run = await attestRun(manifestPath);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method =
      init?.method ?? (input instanceof Request ? input.method : "GET");
    if (
      method !== "GET" ||
      url.origin !== "https://api.clerk.com" ||
      !/^\/v1\/(jwks|sessions\/[^/]+|users\/[^/]+)$/.test(url.pathname)
    )
      throw Error(
        "Unexpected external request during controlled producer setup.",
      );
    return originalFetch(input, init);
  };
  try {
    process.env.DATABASE_URL = run.manifest.database;
    process.env.DATABASE_URL_UNPOOLED = run.manifest.database;
    const evidence = await seedFixtures(run, workspaceId);
    const evidencePath = path.join(
      path.dirname(run.manifestPath),
      "producer-fixtures.json",
    );
    await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    await chmod(evidencePath, 0o600);
    console.log(JSON.stringify({ ...evidence, evidencePath }));
  } finally {
    const { closeDb } = await import(
      pathToFileURL(path.join(ROOT, "apps/web/src/lib/db/index.ts"))
    );
    await closeDb();
    await run.client.end({ timeout: 5 });
    globalThis.fetch = originalFetch;
    delete process.env.VERIFY_PRODUCER_SESSION_TOKEN;
  }
}

main().catch((error) => {
  // Errors from database/keyring/provider paths are intentionally redacted.
  const safeMessage =
    error?.message ===
    "Synthetic YouTube/keyring runtime configuration is missing or not fixture-scoped."
      ? error.message
      : String(error?.message ?? "Producer fixture seeding failed.").replace(
          /postgres(?:ql)?:\/\/[^\s]*/gi,
          "[database-url]",
        );
  console.error(safeMessage);
  process.exitCode = 1;
});
