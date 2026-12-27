import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

function generateTrustOption() {
  const fixture = mkdtempSync(join(tmpdir(), "database trust-"));
  try {
    mkdirSync(join(fixture, "scripts"));
    mkdirSync(join(fixture, "ops"));
    const generator = pathToFileURL(
      join(fixture, "scripts", "database-trust-option.mjs"),
    );
    copyFileSync(
      new URL("../scripts/database-trust-option.mjs", import.meta.url),
      generator,
    );
    copyFileSync(
      new URL("./database-trust.mjs", import.meta.url),
      join(fixture, "ops", "database-trust.mjs"),
    );

    const generated = spawnSync(process.execPath, [fileURLToPath(generator)], {
      cwd: fixture,
      env: { ...process.env, NODE_OPTIONS: "" },
      encoding: "utf8",
    });
    assert.equal(generated.status, 0, generated.stderr);
    return generated.stdout.trim();
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

const option = generateTrustOption();
const ca = readFileSync(
  new URL("./fixtures/database-ca.pem", import.meta.url),
  "utf8",
);

test("adds the configured CA without removing default roots", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      "import{getCACertificates,rootCertificates}from'node:tls';import{X509Certificate}from'node:crypto';const fingerprints=new Set(getCACertificates('default').map(c=>new X509Certificate(c).fingerprint256));if(!rootCertificates.every(c=>fingerprints.has(new X509Certificate(c).fingerprint256))||!fingerprints.has(new X509Certificate(process.env.DATABASE_SSL_CA).fingerprint256))process.exit(1)",
    ],
    {
      env: {
        ...process.env,
        NODE_OPTIONS: option,
        DATABASE_SSL_CA: ca,
      },
      encoding: "utf8",
    },
  );
  assert.equal(result.status, 0, result.stderr);
});

for (const ca of [undefined, "not a certificate"]) {
  test(`rejects ${ca ? "malformed" : "missing"} CA before the entrypoint`, () => {
    const env = { ...process.env, NODE_OPTIONS: option };
    if (ca) env.DATABASE_SSL_CA = ca;
    else delete env.DATABASE_SSL_CA;
    const result = spawnSync(
      process.execPath,
      ["-e", "console.log('started')"],
      {
        env,
        encoding: "utf8",
      },
    );
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, "");
  });
}
