import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { policyId } from "./decoded-media-policy-id.json";

const provisioner = resolve(
  import.meta.dirname,
  "../../../../../scripts/provision-creative-decoder.mjs",
);

// Exercise the real provisioner and its guards without starting the SDK.
// The marker is emitted only when Node evaluates the replacement module.
const sandboxProbe = `data:text/javascript,${encodeURIComponent(`
  import { registerHooks } from "node:module";
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier !== "@vercel/sandbox") return nextResolve(specifier, context);
      return {
        shortCircuit: true,
        url: 'data:text/javascript,export const Sandbox = {}; console.log("sandbox imported");',
      };
    },
  });
`)}`;

function runProvisioner(image: string, timeout: number) {
  return promisify(execFile)(
    process.execPath,
    ["--import", sandboxProbe, provisioner],
    {
      env: { NODE_ENV: "test", CREATIVE_DECODER_BASE_IMAGE: image },
      timeout,
      maxBuffer: 65536,
    },
  );
}

it("rejects missing image configuration before importing the sandbox SDK", async () => {
  await expect(runProvisioner("", 3000)).rejects.toMatchObject({
    code: 1,
    stdout: "",
    stderr: expect.stringContaining(
      "Set a reviewed clean managed or custom base image",
    ),
  });
});

it("imports the sandbox SDK for a pinned image and requires host authentication", async () => {
  await expect(
    runProvisioner(`example.invalid/base@sha256:${"a".repeat(64)}`, 10_000),
  ).rejects.toMatchObject({
    code: 1,
    stdout: "sandbox imported\n",
    stderr: expect.stringContaining("Host OIDC authentication is required."),
  });
});

it("ships the exact policy bundle and sanitizes installation failures", async () => {
  const base = resolve(
    import.meta.dirname,
    "../../../../../scripts/creative-decoder",
  );
  const hash = createHash("sha256");
  for (const name of ["worker.cjs", "launcher.c"])
    hash.update(await readFile(resolve(base, name)));
  expect(hash.digest("hex")).toBe(policyId);
  try {
    await promisify(execFile)(
      process.execPath,
      [
        resolve(base, "worker.cjs"),
        "--inspect",
        "untrusted-policy",
        "image/png",
      ],
      { timeout: 3000, maxBuffer: 65536 },
    );
    throw new Error("Worker unexpectedly accepted an invalid installation");
  } catch (error) {
    expect(error).toMatchObject({
      code: 1,
      stdout: '{"version":1,"error":"MEDIA_REJECTED"}',
      stderr: "",
    });
  }
});

it("keeps the executor-bearing policy inside reviewed infrastructure adapters", async () => {
  const { readdir } = await import("node:fs/promises");
  const root = resolve(import.meta.dirname, "../../../..");
  const allowed = new Set([
    "modules/creative/infrastructure/media/decoded-media-probe.ts",
    "modules/creative/infrastructure/media/decoded-media-child.ts",
    "modules/creative/infrastructure/media/decoded-media-worker.ts",
    "modules/creative/infrastructure/media/sandbox-decoded-media-probe.ts",
  ]);
  const violations: string[] = [];
  const files = (await readdir(root, { recursive: true })).filter(
    (name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name),
  );
  // Bound concurrent reads while avoiding one filesystem round trip per file in series.
  for (let i = 0; i < files.length; i += 32) {
    const batch = files.slice(i, i + 32);
    const sources = await Promise.all(
      batch.map((name) => readFile(resolve(root, name), "utf8")),
    );
    sources.forEach((source, index) => {
      const name = batch[index];
      if (
        /from\s+["'][^"']*\/decoded-media-policy["']/.test(source) &&
        !allowed.has(name)
      )
        violations.push(name);
    });
  }
  expect(violations).toEqual([]);
});
