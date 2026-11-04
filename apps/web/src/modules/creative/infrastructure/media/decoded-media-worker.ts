import { createHash } from "node:crypto";
import { chmod, chown, lstat, readFile, rename } from "node:fs/promises";
import { runBoundedDecoderChild } from "./decoded-media-child";
import {
  assertMediaInput,
  inspectDecodedMediaPolicy,
} from "./decoded-media-policy";

const ROOT = "/opt/creative-decoder";
const SAFE_ENV = {
  PATH: "/usr/bin:/bin",
  LANG: "C",
  LC_ALL: "C",
  HOME: "/nonexistent",
  MAGICK_THREAD_LIMIT: "1",
};
async function immutable(path: string, mode: number) {
  const file = await lstat(path);
  if (
    file.isSymbolicLink() ||
    file.uid !== 0 ||
    file.gid !== 0 ||
    (file.mode & 0o7777) !== mode
  )
    throw new Error("Untrusted installation");
  return file;
}
async function verify(expected: string) {
  if (!/^[a-f0-9]{64}$/.test(expected) || process.getuid?.() !== 0)
    throw new Error("Invalid controller");
  await immutable("/opt", 0o755);
  await immutable(ROOT, 0o755);
  await immutable(`${ROOT}/manifest.json`, 0o444);
  const manifest = JSON.parse(await readFile(`${ROOT}/manifest.json`, "utf8"));
  if (manifest.policyId !== expected) throw new Error("Policy mismatch");
  const policyHash = createHash("sha256");
  for (const name of ["worker.cjs", "launcher.c"])
    policyHash.update(await readFile(`${ROOT}/${name}`));
  if (policyHash.digest("hex") !== expected)
    throw new Error("Policy artifact mismatch");
  for (const [name, digest] of Object.entries(manifest.files)) {
    if (
      !["worker.cjs", "launcher", "launcher.c"].includes(name) ||
      typeof digest !== "string"
    )
      throw new Error("Invalid manifest");
    const file = await immutable(
      `${ROOT}/${name}`,
      name === "launcher" ? 0o555 : 0o444,
    );
    if (
      !file.isFile() ||
      createHash("sha256")
        .update(await readFile(`${ROOT}/${name}`))
        .digest("hex") !== digest
    )
      throw new Error("Artifact mismatch");
  }
  if (
    Object.keys(manifest.files).sort().join(",") !==
    "launcher,launcher.c,worker.cjs"
  )
    throw new Error("Incomplete manifest");
}
async function main() {
  const [mode, expected, mime] = process.argv.slice(2);
  await verify(expected ?? "");
  if (mode === "--attest" && process.argv.length === 4) {
    process.stdout.write(JSON.stringify({ version: 1, policyId: expected }));
    return;
  }
  if (mode !== "--inspect" || process.argv.length !== 5)
    throw new Error("Invalid command");
  const directory = await immutable("/input", 0o755);
  if (!directory.isDirectory()) throw new Error("Invalid input directory");
  const transfer = await lstat("/vercel/sandbox/media-transfer");
  if (!transfer.isFile() || transfer.isSymbolicLink())
    throw new Error("Invalid transfer");
  assertMediaInput(transfer.size, mime ?? "");
  await rename("/vercel/sandbox/media-transfer", "/input/media");
  await chown("/input/media", 0, 0);
  await chmod("/input/media", 0o444);
  const input = await immutable("/input/media", 0o444);
  const inspection = await inspectDecodedMediaPolicy(
    input.size,
    mime ?? "",
    async (program, args) => {
      const result = await runBoundedDecoderChild(
        "/usr/bin/setpriv",
        [
          "--reuid=1001",
          "--regid=1001",
          "--clear-groups",
          "--inh-caps=-all",
          "--ambient-caps=-all",
          "--bounding-set=-all",
          "--no-new-privs",
          "--",
          "/usr/bin/prlimit",
          "--cpu=10",
          "--as=1073741824",
          "--nproc=9",
          "--nofile=64",
          "--fsize=268435456",
          "--",
          `${ROOT}/launcher`,
          `/usr/bin/${program}`,
          ...args,
        ],
        {
          env: SAFE_ENV as unknown as NodeJS.ProcessEnv,
          cwd: "/tmp/creative-decoder",
        },
      );
      return { stdout: result.stdout };
    },
  );
  process.stdout.write(JSON.stringify({ version: 1, inspection }));
}
main().catch(() => {
  process.stdout.write('{"version":1,"error":"MEDIA_REJECTED"}');
  process.exitCode = 1;
});
