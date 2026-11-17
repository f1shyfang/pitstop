#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SCRIPT), "../../../..");
const CONTROL = path.join(path.dirname(SCRIPT), "control.py");
const appRequire = createRequire(path.join(ROOT, "apps/web/package.json"));
const YOUTUBE_SCOPE = "https://www.googleapis.com/auth/youtube.upload";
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

  const processStamp = run("ps", ["-p", String(manifest.pid), "-o", "lstart="]);
  assertCommandOk(processStamp, "Recorded Next process lookup");
  if (processStamp.stdout.trim() !== manifest.started.trim())
    fail("The recorded Next process is missing or has been replaced.");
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

async function makeSyntheticMp4(outputPath) {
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
    "color=c=0x274C77:s=320x568:r=24:d=1.2",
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

function assertSyntheticRuntimeConfig(keyring, appOrigin) {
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
    process.env.GOOGLE_CLIENT_ID !== "slowlane-fixture-client-id" ||
    process.env.GOOGLE_CLIENT_SECRET !== "slowlane-fixture-client-secret" ||
    process.env.APP_ORIGIN !== appOrigin ||
    process.env.CREATIVE_MEDIA_S3_BUCKET !== "slowlane-verify-fixture" ||
    process.env.AWS_REGION !== "us-east-1" ||
    process.env.CREATIVE_MEDIA_SESSION_SECRET !==
      "slowlane-fixture-session-secret-0123456789" ||
    process.env.CREATIVE_MEDIA_S3_ENDPOINT !==
      "https://slowlane-fixture.invalid" ||
    process.env.AWS_ACCESS_KEY_ID !== "slowlane-fixture-access" ||
    process.env.AWS_SECRET_ACCESS_KEY !== "slowlane-fixture-secret"
  )
    fail(
      "Synthetic YouTube/keyring runtime configuration is missing or not fixture-scoped.",
    );
}

async function makeSyntheticPrivateStorage(bytes, workspaceId, idempotencyKey) {
  const { createS3PrivateMediaStorage } = await import(
    pathToFileURL(
      path.join(
        ROOT,
        "apps/web/src/modules/creative/infrastructure/media/s3-private-storage.ts",
      ),
    )
  );
  const { S3Client } = appRequire("@aws-sdk/client-s3");
  const client = new S3Client({
    region: "us-east-1",
    endpoint: "https://slowlane-fixture.invalid",
    forcePathStyle: true,
    credentials: {
      accessKeyId: "slowlane-fixture-access",
      secretAccessKey: "slowlane-fixture-secret",
    },
  });
  // The only allowed send is captured locally. The .invalid endpoint cannot be
  // reached, so this proves the production PutObject contract without a request.
  client.send = async (command) => {
    if (
      command?.constructor?.name !== "PutObjectCommand" ||
      command.input?.Bucket !== "slowlane-verify-fixture" ||
      command.input?.Body?.byteLength !== bytes.byteLength ||
      command.input?.Metadata?.workspace !== workspaceId ||
      command.input?.Metadata?.sha256 !==
        createHash("sha256").update(bytes).digest("hex")
    )
      fail(
        "Synthetic object-store boundary rejected an unexpected storage command.",
      );
    return { VersionId: "fixture-object-v1" };
  };
  const storage = createS3PrivateMediaStorage({
    bucket: "slowlane-verify-fixture",
    region: "us-east-1",
    sessionSecret: "slowlane-fixture-session-secret-0123456789",
    endpoint: "https://slowlane-fixture.invalid",
    accessKeyId: "slowlane-fixture-access",
    secretAccessKey: "slowlane-fixture-secret",
    client,
  });
  const object = await storage.putImmutable({
    workspaceId,
    bytes,
    contentType: "video/mp4",
    idempotencyKey,
  });
  const signedRead = await storage.issueRead({
    workspaceId,
    objectKey: object.objectKey,
    objectVersion: object.objectVersion,
    ttlSeconds: 60,
  });
  if (new URL(signedRead).hostname !== "slowlane-fixture.invalid")
    fail(
      "Synthetic media read URL did not target the intercepted fixture host.",
    );
  return { ...object, storageHost: "slowlane-fixture.invalid" };
}

async function seedFixtures(run, workspaceId) {
  const { manifest, manifestPath, scratch, client } = run;
  const {
    hashCreativeInput,
    createDurableCredentialVault,
    publishingKeyringFromEnvironment,
    drizzle,
    sql,
    createBillingConsumerRuntime,
  } = await loadProductionHelpers();
  const keyring = publishingKeyringFromEnvironment();
  assertSyntheticRuntimeConfig(keyring, manifest.url);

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
  const quoteId = randomUUID();
  const generationJobId = randomUUID();
  const annotationRevisionId = randomUUID();
  const assetVersion = 1;
  const title = `Synthetic producer output ${creativeId.slice(0, 8)}`;
  const mediaPath = path.join(
    scratch,
    "producer-fixtures",
    workspaceId,
    `${mediaId}.mp4`,
  );
  const bytes = await makeSyntheticMp4(mediaPath);
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const storedObject = await makeSyntheticPrivateStorage(
    bytes,
    workspaceId,
    `creative:${generationJobId}:output:0`,
  );
  const { objectKey, objectVersion: storageVersion } = storedObject;
  const input = {
    creativeId,
    variantId,
    title,
    operation: "video",
    prompt:
      "Synthetic external producer fixture; no provider generated this asset.",
    output: { width: 320, height: 568, durationMs: 1200, mime: "video/mp4" },
  };
  const inputHash = hashCreativeInput(input);
  const annotation = {
    variantId,
    variantVersion: 1,
    variantInputHash: inputHash,
    creativeId,
    annotationRevisionId,
  };
  const jobSnapshot = {
    ...annotation,
    generationOption: "synthetic-producer-fixture",
  };
  const quoteSnapshot = {
    ...annotation,
    generationOption: "synthetic-producer-fixture",
  };
  const quoteHash = hashCreativeInput(quoteSnapshot);
  const jobHash = hashCreativeInput(jobSnapshot);
  const resultManifest = {
    objects: [
      {
        assetId: mediaId,
        objectKey,
        objectVersion: storageVersion,
        mime: "video/mp4",
        byteSize: bytes.byteLength,
        checksumSha256: checksum,
        assetVersion,
      },
    ],
  };
  const db = drizzle(client);
  const billingRuntime = createBillingConsumerRuntime({
    identityServices: { actor: async () => ({ userId: actorId }) },
  });
  const vault = createDurableCredentialVault(keyring, {
    activeKeyId: process.env.PUBLISHING_KEYRING_ACTIVE_ID,
  });
  const youtubeScopes = [YOUTUBE_SCOPE];
  const accessToken = `synthetic-youtube-token-${randomUUID()}`;
  const refreshToken = `synthetic-youtube-refresh-${randomUUID()}`;
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  let credentialId;
  let billingAccountId;
  await db.transaction(async (tx) => {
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
      verifiedCredential.payload.scopes.length !== 1 ||
      verifiedCredential.payload.scopes[0] !== YOUTUBE_SCOPE ||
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
        ARRAY[${YOUTUBE_SCOPE}]::text[],${JSON.stringify({ youtube_shorts: true })}::jsonb,
        ${credentialId}::uuid)
    `);

    const accountRows = await tx.execute(sql`
      insert into billing_accounts(owner_actor_id,state,financial_hold)
      values (${actorId},'active',false) returning id
    `);
    const account = Array.from(accountRows)[0];
    billingAccountId = account.id;
    const catalogVersion = `slowlane-fixture-${workspaceId}`;
    const catalogSnapshot = {
      features: { publishing: true },
      caps: { social_connections: 5 },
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
        ${title},'video','video',${JSON.stringify({ source: "synthetic_external_producer_fixture" })}::jsonb)
    `);
    await tx.execute(sql`
      insert into creative_variants(workspace_id,id,creative_id,created_by,lifecycle,
        draft_input,draft_input_hash,submitted_input,input_hash,result_manifest,version)
      values (${workspaceId}::uuid,${variantId}::uuid,${creativeId}::uuid,${actorId}::uuid,'ready',
        ${JSON.stringify(input)}::jsonb,${inputHash},${JSON.stringify(input)}::jsonb,
        ${inputHash},${JSON.stringify(resultManifest)}::jsonb,${assetVersion})
    `);
    await tx.execute(sql`
      insert into creative_annotation_revisions(workspace_id,id,variant_id,revision,caption,edited_by)
      values (${workspaceId}::uuid,${annotationRevisionId}::uuid,${variantId}::uuid,1,
        'Synthetic producer fixture for scheduling verification.',${actorId}::uuid)
    `);
    await tx.execute(sql`
      insert into creative_annotation_heads(workspace_id,variant_id,revision_id,version)
      values (${workspaceId}::uuid,${variantId}::uuid,${annotationRevisionId}::uuid,1)
    `);
    await tx.execute(sql`
      insert into creative_quotes(workspace_id,id,actor_id,operation,input_snapshot,input_hash,
        billing_quote_id,price,capability_version,expires_at,approved_at)
      values (${workspaceId}::uuid,${quoteId}::uuid,${actorId}::uuid,'video',
        ${JSON.stringify(quoteSnapshot)}::jsonb,${quoteHash},
        ${`synthetic:${quoteId}`},'{}'::jsonb,'synthetic-producer-fixture',
        now()+interval '30 days',now())
    `);
    await tx.execute(sql`
      insert into creative_jobs(workspace_id,id,actor_id,quote_id,operation,input_snapshot,input_hash,
        idempotency_key,request_hash,provider_client_ref,execution_state,settlement_state,
        result_manifest,output_quota_key,output_quota_bytes,output_quota_state,output_quota_reservation_id)
      values (${workspaceId}::uuid,${generationJobId}::uuid,${actorId}::uuid,${quoteId}::uuid,'video',
        ${JSON.stringify(jobSnapshot)}::jsonb,${jobHash},${`fixture:${generationJobId}`},
        ${jobHash},${`synthetic-producer:${generationJobId}`},'output_verified','captured',
        ${JSON.stringify(resultManifest)}::jsonb,${`synthetic:${generationJobId}`},
        ${bytes.byteLength},'committed',${`synthetic-reservation:${generationJobId}`})
    `);
    await tx.execute(sql`
      update creative_quotes set consumed_by_job_id=${generationJobId}::uuid
       where workspace_id=${workspaceId}::uuid and id=${quoteId}::uuid
    `);
    await tx.execute(sql`
      insert into creative_media(workspace_id,id,created_by,object_key,storage_version,source_job_id,
        reservation_id,context,original_name,declared_bytes,byte_size,mime,checksum_sha256,
        width,height,duration_ms,multipart_state,status,upload_state,quota_state,expires_at,version)
      values (${workspaceId}::uuid,${mediaId}::uuid,${actorId}::uuid,${objectKey},${storageVersion},
        ${generationJobId}::uuid,${`synthetic-reservation:${generationJobId}`},'generated_output',
        ${`${title}.mp4`},${bytes.byteLength},${bytes.byteLength},'video/mp4',${checksum},
        320,568,1200,'complete','ready','complete','committed',now()+interval '30 days',${assetVersion})
    `);

    const { listPlanningOrganicAccountsInTransaction } = await import(
      pathToFileURL(
        path.join(ROOT, "apps/web/src/modules/publishing/composition.ts"),
      )
    );
    const connected = await listPlanningOrganicAccountsInTransaction(
      tx,
      { userId: actorId },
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

    const entitlement = await billingRuntime.publishing.requireEntitlement(tx, {
      kind: "identity",
      actor: { userId: actorId },
      workspaceId,
    });
    if (entitlement.decision !== "allowed" || BigInt(entitlement.cap) < 1n)
      fail(
        "The production publishing entitlement boundary rejected the synthetic Billing baseline.",
      );
  });

  return {
    status: "seeded",
    createdAt: new Date().toISOString(),
    workspaceId,
    actorId,
    accountId,
    credentialId,
    creativeId,
    variantId,
    mediaId,
    assetVersion,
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
      browserInterceptHost: storedObject.storageHost,
    },
    producerBoundary: {
      setupSteps: [
        "Created a disposable, correctly encrypted YouTube credential bound to this workspace, account subject, current fixture keyring, granted YouTube upload scope, and future expiry.",
        "Seeded an approved, enabled, current synthetic paid Billing subscription and publishing catalog baseline consumed by production entitlement checks.",
        "Seeded one coherent Creative output using the production creative input hash helper, a valid locally encoded MP4, immutable annotation head, approved quote, output_verified/captured job, and matching manifest, SHA-256, byte count, and storage version.",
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
    await run.client.end({ timeout: 5 });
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
