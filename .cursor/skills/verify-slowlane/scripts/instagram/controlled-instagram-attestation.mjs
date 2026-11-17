/** Controlled verification boundary only, never an application capability. */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";

export const controlledFixtureQualification =
  "CONTROLLED_FIXTURE_ONLY_NOT_REAL_META_LOGIN_APP_REVIEW_BUSINESS_VERIFICATION_OR_OPERATOR_APPROVAL";
export function controlledFixtureUse() {
  const result = {
    protocol: "instagram_reviewed_use_v1",
    product: "instagram_facebook_login_page_linked",
    appId: "123456",
    graphVersion: "v27.0",
    reviewedAt: "2026-11-16T00:00:00.000Z",
  };
  for (const key of [
    "appReviewEvidenceSha256",
    "businessVerificationEvidenceSha256",
    "allowedDiscoveryUseEvidenceSha256",
    "minimalAccountingRetentionEvidenceSha256",
    "applicableAgreementsEvidenceSha256",
    "licensingRetentionBackupPolicySha256",
    "graphContractSha256",
  ])
    result[key] = createHash("sha256")
      .update("verify-slowlane-controlled-fixture-only:" + key)
      .digest("hex");
  return result;
}
export const controlledPgQuery =
  "SELECT json_build_object('name',current_database(),'oid',(SELECT oid::text FROM pg_database WHERE datname=current_database()),'role',current_user,'address',host(inet_server_addr()),'port',inet_server_port(),'version',current_setting('server_version_num'),'directory',current_setting('data_directory'),'migrations',(SELECT count(*) FROM drizzle.__drizzle_migrations));";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const deny = () => {
  throw Error("controlled_instagram_owned_run_attestation_failed");
};
export function validateControlledPgIdentity(state, actual) {
  const original = state.controlled_meta_transport?.postgres_identity;
  if (!original || !actual || actual.migrations !== 26) deny();
  for (const key of [
    "name",
    "oid",
    "role",
    "address",
    "port",
    "version",
    "directory",
  ])
    if (original[key] !== actual[key]) deny();
  const url = new URL(state.database);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.hostname !== "127.0.0.1" ||
    url.password ||
    url.search ||
    url.hash ||
    actual.address !== "127.0.0.1" ||
    actual.port !== Number(url.port) ||
    actual.name !== url.pathname.slice(1) ||
    actual.role !== decodeURIComponent(url.username) ||
    !/^\d+$/.test(actual.oid) ||
    !/^17[0-9]{4}$/.test(actual.version) ||
    realpathSync(actual.directory) !==
      realpathSync(path.join(state.scratch, "pg"))
  )
    deny();
  return Object.freeze({ ...original });
}
export function attestControlledInstagram() {
  try {
    const manifest = process.env.VERIFY_CONTROLLED_INSTAGRAM_MANIFEST;
    if (
      process.env.VERIFY_CONTROLLED_INSTAGRAM !== "1" ||
      !manifest ||
      !path.isAbsolute(manifest)
    )
      deny();
    const actualManifest = realpathSync(manifest),
      state = JSON.parse(readFileSync(actualManifest, "utf8")),
      meta = state.controlled_meta_transport;
    const scratch = realpathSync(state.scratch),
      web = realpathSync(path.join(scratch, "repo/apps/web"));
    if (meta?.qualification !== controlledFixtureQualification) deny();
    const expectedUse = controlledFixtureUse(),
      actualUse = JSON.parse(
        process.env.PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON ?? "null",
      );
    if (
      !actualUse ||
      Object.keys(actualUse).length !== Object.keys(expectedUse).length ||
      Object.entries(expectedUse).some(
        ([key, value]) => actualUse[key] !== value,
      ) ||
      process.env.PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON !==
        state.synthetic_producer_environment
          ?.PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON
    )
      deny();
    if (
      state.cleaned ||
      state.producer_fixtures !== true ||
      state.live_relay !== false ||
      state.brand_refresh?.enabled ||
      state.publishing_factory_scope?.worker_started !== false ||
      state.migrations !== 26 ||
      !path.basename(scratch).startsWith("slowlane-verify-") ||
      actualManifest.startsWith(scratch + path.sep) ||
      realpathSync(process.cwd()) !== web ||
      !meta?.enabled ||
      meta.forbids_publication !== true ||
      meta.ready_after_migration !== true ||
      meta.worker_started !== false ||
      meta.content_fetch_endpoint_approved !== false ||
      meta.migrations !== 26 ||
      meta.run_manifest !== actualManifest ||
      realpathSync(meta.owned_web_root) !== web ||
      meta.query_sha256 !== hash(controlledPgQuery)
    )
      deny();
    const origin = new URL(state.url);
    if (
      origin.protocol !== "http:" ||
      !["127.0.0.1", "localhost"].includes(origin.hostname) ||
      origin.port !== String(state.port) ||
      origin.origin !== process.env.APP_ORIGIN
    )
      deny();
    if (
      process.env.META_APP_ID !== "123456" ||
      process.env.META_APP_SECRET !==
        "slowlane-browser-controlled-meta-secret" ||
      process.env.META_GRAPH_VERSION !== "v27.0"
    )
      deny();
    const folder = realpathSync(
      path.join(
        scratch,
        "repo/.cursor/skills/verify-slowlane/scripts/instagram",
      ),
    );
    if (realpathSync(meta.helper_directory) !== folder) deny();
    for (const [name, digest] of Object.entries(meta.helper_sha256 ?? {})) {
      if (
        !/^[a-z0-9-]+[.]mjs$/.test(name) ||
        !/^[a-f0-9]{64}$/.test(digest) ||
        hash(readFileSync(path.join(folder, name))) !== digest
      )
        deny();
    }
    if (Object.keys(meta.helper_sha256 ?? {}).length !== 10) deny();
    const journal = JSON.parse(
      readFileSync(path.join(web, "drizzle/meta/_journal.json"), "utf8"),
    ).entries;
    if (
      journal?.length !== 26 ||
      journal[25]?.tag !== "0033_instagram_publication_v3"
    )
      deny();
    if (meta.actual_psql !== path.join(realpathSync(state.pgbin), "psql"))
      deny();
    const result = execFileSync(
      meta.actual_psql,
      [
        "-X",
        state.database,
        "-v",
        "ON_ERROR_STOP=1",
        "-Atc",
        controlledPgQuery,
      ],
      {
        cwd: web,
        encoding: "utf8",
        timeout: 10000,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const identity = validateControlledPgIdentity(
      state,
      JSON.parse(result.trim()),
    );
    return Object.freeze({
      state,
      identity,
      origin: origin.origin,
      eventFile: path.join(
        path.dirname(actualManifest),
        "controlled-meta-events.jsonl",
      ),
    });
  } catch {
    deny();
  }
}
