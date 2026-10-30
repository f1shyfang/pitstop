import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const base = new URL("../", import.meta.url);
const output = new URL("scripts/creative-decoder/worker.cjs", base);
await mkdir(new URL("scripts/creative-decoder/", base), { recursive: true });
await build({
  absWorkingDir: fileURLToPath(base),
  entryPoints: [
    fileURLToPath(
      new URL(
        "src/modules/creative/infrastructure/media/decoded-media-worker.ts",
        base,
      ),
    ),
  ],
  outfile: fileURLToPath(output),
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  legalComments: "none",
});
const hash = createHash("sha256");
for (const path of [
  output,
  new URL("scripts/creative-decoder/launcher.c", base),
])
  hash.update(await readFile(path));
await writeFile(
  new URL(
    "src/modules/creative/infrastructure/media/decoded-media-policy-id.json",
    base,
  ),
  `${JSON.stringify({ policyId: hash.digest("hex") }, null, 2)}\n`,
);
