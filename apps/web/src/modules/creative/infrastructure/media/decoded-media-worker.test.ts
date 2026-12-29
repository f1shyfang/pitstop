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

it("loads the native provisioner and rejects missing image configuration before authentication", async () => {
  await expect(
    promisify(execFile)(process.execPath, [provisioner], {
      env: { ...process.env, CREATIVE_DECODER_BASE_IMAGE: "" },
      timeout: 3000,
      maxBuffer: 65536,
    }),
  ).rejects.toMatchObject({
    code: 1,
    stderr: expect.stringContaining(
      "Set a reviewed clean managed or custom base image",
    ),
  });
});

it("loads the sandbox SDK for a pinned image and requires host authentication", async () => {
  await expect(
    promisify(execFile)(process.execPath, [provisioner], {
      env: {
        NODE_ENV: "test",
        CREATIVE_DECODER_BASE_IMAGE: `example.invalid/base@sha256:${"a".repeat(64)}`,
      },
      timeout: 10_000,
      maxBuffer: 65536,
    }),
  ).rejects.toMatchObject({
    code: 1,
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
  for (const name of await readdir(root, { recursive: true })) {
    if (!/\.tsx?$/.test(name) || /\.test\.tsx?$/.test(name)) continue;
    const source = await readFile(resolve(root, name), "utf8");
    if (
      /from\s+["'][^"']*\/decoded-media-policy["']/.test(source) &&
      !allowed.has(name)
    )
      violations.push(name);
  }
  expect(violations).toEqual([]);
});
