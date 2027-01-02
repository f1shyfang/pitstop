import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import dns from "node:dns";
import dnsPromises from "node:dns/promises";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  attestControlledInstagram,
  controlledFixtureQualification,
  controlledFixtureUse,
  controlledPgQuery,
} from "./controlled-instagram-attestation.mjs";
import { combinedControlledInstagramBrowserArgs } from "./controlled-instagram-browser-args.mjs";
import { installControlledInstagramNetwork } from "./controlled-instagram-network.mjs";
import { fixtureMeta as f } from "./controlled-meta.mjs";
import { fixtureR2BrowserArgs } from "./fixture-r2-browser.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const helpers = [
  "controlled-meta.mjs",
  "fixture-r2-state.mjs",
  "fixture-r2-transport.mjs",
  "fixture-r2-presigner.mjs",
  "fixture-r2-network-guard.mjs",
  "fixture-r2-browser.mjs",
  "controlled-instagram-attestation.mjs",
  "controlled-instagram-network.mjs",
  "controlled-instagram-preload.mjs",
  "controlled-instagram-browser-args.mjs",
];
function fixture({ corruptHistory = false } = {}) {
  const directory = mkdtempSync(
      path.join(tmpdir(), "controlled-instagram-unit-"),
    ),
    scratch = path.join(directory, "slowlane-verify-owned"),
    web = path.join(scratch, "repo/apps/web"),
    folder = path.join(
      scratch,
      "repo/.cursor/skills/verify-slowlane/scripts/instagram",
    ),
    bin = path.join(directory, "bin"),
    pg = path.join(scratch, "pg"),
    manifest = path.join(directory, "run.json");
  for (const d of [folder, bin, pg, path.join(web, "drizzle/meta")])
    mkdirSync(d, { recursive: true });
  const pins = {};
  for (const name of helpers) {
    copyFileSync(new URL(name, import.meta.url), path.join(folder, name));
    pins[name] = sha(readFileSync(path.join(folder, name)));
  }
  const source = path.resolve(import.meta.dirname, "../../../../../apps/web/drizzle");
  const journal = "meta/_journal.json";
  copyFileSync(path.join(source, journal), path.join(web, "drizzle", journal));
  const history = JSON.parse(readFileSync(path.join(source, journal))).entries.map(
    ({ idx, when, tag }) => {
      const file = path.join(source, tag + ".sql");
      copyFileSync(file, path.join(web, "drizzle", tag + ".sql"));
      return [idx + 1, when, sha(readFileSync(file))];
    },
  );
  if (corruptHistory) history[25][2] = "0".repeat(64);
  const identity = {
    name: "slowlane_verify",
    oid: "12345",
    role: "fixture_owner",
    address: "127.0.0.1",
    port: 55401,
    version: "170012",
    directory: pg,
  };
  // Portable process adapter only: NOT a PostgreSQL server or native proof.
  const psql = path.join(bin, "psql"),
    calls = path.join(directory, "psql-calls.jsonl");
  writeFileSync(
    psql,
    "#!/usr/bin/env python3\nimport json,sys\nwith open(" +
      JSON.stringify(calls) +
      ',"a") as out: out.write(json.dumps(sys.argv[1:])+"\\n")\nprint(' +
      JSON.stringify(JSON.stringify({ ...identity, migrations: 52, history })) +
      ")\n",
  );
  chmodSync(psql, 0o700);
  const state = {
    scratch,
    pgbin: bin,
    database: "postgresql://fixture_owner@127.0.0.1:55401/slowlane_verify",
    port: 54321,
    url: "http://127.0.0.1:54321",
    migrations: 52,
    producer_fixtures: true,
    live_relay: false,
    brand_refresh: { enabled: false },
    publishing_factory_scope: { worker_started: false },
    synthetic_producer_environment: {
      PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON: JSON.stringify(
        controlledFixtureUse(),
      ),
    },
    controlled_meta_transport: {
      qualification: controlledFixtureQualification,
      enabled: true,
      forbids_publication: true,
      ready_after_migration: true,
      worker_started: false,
      content_fetch_endpoint_approved: false,
      migrations: 52,
      run_manifest: manifest,
      owned_web_root: web,
      helper_directory: folder,
      helper_sha256: pins,
      query_sha256: sha(controlledPgQuery),
      actual_psql: psql,
      postgres_identity: identity,
    },
  };
  writeFileSync(manifest, JSON.stringify(state));
  const previous = {
    cwd: process.cwd(),
    env: Object.fromEntries(
      [
        "VERIFY_CONTROLLED_INSTAGRAM",
        "VERIFY_CONTROLLED_INSTAGRAM_MANIFEST",
        "APP_ORIGIN",
        "META_APP_ID",
        "META_APP_SECRET",
        "META_GRAPH_VERSION",
        "PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON",
      ].map((n) => [n, process.env[n]]),
    ),
  };
  process.chdir(web);
  Object.assign(process.env, {
    VERIFY_CONTROLLED_INSTAGRAM: "1",
    VERIFY_CONTROLLED_INSTAGRAM_MANIFEST: manifest,
    APP_ORIGIN: state.url,
    META_APP_ID: f.appId,
    META_APP_SECRET: f.appSecret,
    META_GRAPH_VERSION: f.version,
    PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON:
      state.synthetic_producer_environment
        .PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON,
  });
  return {
    state,
    manifest,
    calls,
    directory,
    write() {
      writeFileSync(manifest, JSON.stringify(state));
    },
    close() {
      process.chdir(previous.cwd);
      for (const [k, v] of Object.entries(previous.env))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
test("portable owned-run attestation invokes psql-X and rejects identity/CWD/journal/helper/config loss", () => {
  const fx = fixture();
  try {
    const accepted = attestControlledInstagram();
    assert.deepEqual(
      accepted.identity,
      fx.state.controlled_meta_transport.postgres_identity,
    );
    const args = JSON.parse(readFileSync(fx.calls, "utf8").trim());
    assert.equal(args[0], "-X");
    assert(args.includes("ON_ERROR_STOP=1"));
    assert.equal(args.at(-1), controlledPgQuery);
    fx.state.controlled_meta_transport.postgres_identity.oid = "99999";
    fx.write();
    assert.throws(attestControlledInstagram, /attestation_failed/);
    fx.state.controlled_meta_transport.postgres_identity.oid = "12345";
    fx.write();
    process.chdir(fx.directory);
    assert.throws(attestControlledInstagram, /attestation_failed/);
    process.chdir(fx.state.controlled_meta_transport.owned_web_root);
    fx.state.migrations = 26;
    fx.write();
    assert.throws(attestControlledInstagram, /attestation_failed/);
    fx.state.migrations = 52;
    fx.write();
    writeFileSync(
      path.join(
        fx.state.controlled_meta_transport.helper_directory,
        "controlled-meta.mjs",
      ),
      "changed",
    );
    assert.throws(attestControlledInstagram, /attestation_failed/);
  } finally {
    fx.close();
  }
});
test("rejects stale, reordered or modified sources before psql", () => {
  const fx = fixture();
  try {
    const file = "drizzle/meta/_journal.json";
    const original = readFileSync(file);
    const journal = JSON.parse(original);
    const { entries } = journal;
    for (const changed of [
      entries.slice(0, 26),
      [entries[1], entries[0], ...entries.slice(2)],
      [{ ...entries[0], when: entries[0].when + 1 }, ...entries.slice(1)],
      [...entries, entries.at(-1)],
    ]) {
      writeFileSync(file, JSON.stringify({ ...journal, entries: changed }, null, 2));
      assert.throws(attestControlledInstagram, /attestation_failed/);
    }
    writeFileSync(file, original);
    writeFileSync("drizzle/0033_instagram_publication_v3.sql", "-- changed");
    assert.throws(attestControlledInstagram, /attestation_failed/);
    assert.throws(() => readFileSync(fx.calls), { code: "ENOENT" });
  } finally {
    fx.close();
  }
});
test("rejects a foreign applied hash even with matching count and identity", () => {
  const fx = fixture({ corruptHistory: true });
  try {
    assert.throws(attestControlledInstagram, /attestation_failed/);
    assert.ok(readFileSync(fx.calls).length);
  } finally {
    fx.close();
  }
});
test("owned localhost origin keeps its exact port and rejects public hosts", () => {
  const fx = fixture();
  try {
    fx.state.url = "http://localhost:54321";
    process.env.APP_ORIGIN = fx.state.url;
    fx.write();
    assert.equal(attestControlledInstagram().origin, fx.state.url);
    for (const origin of [
      "http://localhost:54322",
      "http://localhost.example:54321",
      "http://example.com:54321",
    ]) {
      fx.state.url = origin;
      process.env.APP_ORIGIN = origin;
      fx.write();
      assert.throws(attestControlledInstagram, /attestation_failed/);
    }
  } finally {
    fx.close();
  }
});
test("controlled fetch serves only fixed code/read boundary; original Clerk delegation and direct Meta/DNS denials remain", async () => {
  const fx = fixture(),
    originalFetch = globalThis.fetch;
  let delegated = 0,
    restore;
  try {
    globalThis.fetch = (...args) => {
      delegated++;
      assert.equal(String(args[0]), "https://api.clerk.com/v1/users");
      return Promise.resolve(Response.json({ originalClerkTransport: true }));
    };
    restore = installControlledInstagramNetwork();
    assert.deepEqual(
      await (await fetch("https://api.clerk.com/v1/users")).json(),
      { originalClerkTransport: true },
    );
    assert.equal(delegated, 1);
    assert.deepEqual(
      await (
        await fetch(`https://graph.facebook.com/${f.version}/me`, {
          headers: { authorization: `Bearer ${f.userToken}` },
        })
      ).json(),
      { id: f.userId },
    );
    const q = new URLSearchParams({
      client_id: f.appId,
      client_secret: f.appSecret,
      code: f.code,
      redirect_uri:
        fx.state.url + "/api/publishing/connections/instagram/callback",
    });
    assert.equal(
      (
        await (
          await fetch(
            `https://graph.facebook.com/${f.version}/oauth/access_token?${q}`,
          )
        ).json()
      ).access_token,
      f.userToken,
    );
    await assert.rejects(
      fetch(
        `https://graph.facebook.com/${f.version}/${f.professionalId}/media`,
        { method: "POST" },
      ),
      /forbidden/,
    );
    await assert.rejects(
      fetch(`https://graph.facebook.com/${f.version}/undeclared`),
      /forbidden/,
    );
    assert.equal(delegated, 1);
    assert.throws(
      () => https.request(`https://graph.facebook.com/${f.version}/me`),
      /forbidden/,
    );
    assert.throws(
      () => https.get("https://www.facebook.com/unknown"),
      /forbidden/,
    );
    await assert.rejects(
      dnsPromises.lookup("graph.facebook.com."),
      /forbidden/,
    );
    await new Promise((resolve, reject) =>
      dns.lookup("www.instagram.com", (error) => {
        try {
          assert.match(error.message, /forbidden/);
          resolve();
        } catch (e) {
          reject(e);
        }
      }),
    );
    fx.state.controlled_meta_transport.ready_after_migration = false;
    fx.write();
    await assert.rejects(
      fetch(`https://graph.facebook.com/${f.version}/me`, {
        headers: { authorization: `Bearer ${f.userToken}` },
      }),
      /attestation_failed/,
    );
    const events = readFileSync(
      path.join(fx.directory, "controlled-meta-events.jsonl"),
      "utf8",
    );
    assert(
      !events.includes(f.userToken) &&
        !events.includes(f.appSecret) &&
        !events.includes(q.toString()),
    );
  } finally {
    restore?.();
    globalThis.fetch = originalFetch;
    fx.close();
  }
});
test("combined browser DNS keeps original R2/no-proxy rules in one flag and is opt-in/idempotent", () => {
  const before = [...fixtureR2BrowserArgs],
    after = combinedControlledInstagramBrowserArgs(before);
  assert.deepEqual(before, fixtureR2BrowserArgs);
  assert(after.includes("--no-proxy-server"));
  const flags = after.filter((a) => a.startsWith("--host-resolver-rules="));
  assert.equal(flags.length, 1);
  for (const host of [
    "*.r2.cloudflarestorage.com",
    "facebook.com",
    "*.facebook.com",
    "instagram.com",
    "*.instagram.com",
  ])
    assert(flags[0].includes(`MAP ${host} ~NOTFOUND`));
  assert.deepEqual(combinedControlledInstagramBrowserArgs(after), after);
  assert.throws(
    () => combinedControlledInstagramBrowserArgs(["--no-proxy-server"]),
    /resolver_flag/,
  );
});
