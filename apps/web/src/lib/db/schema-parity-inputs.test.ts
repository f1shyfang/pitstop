import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertSchemaInputsUnchanged,
  captureSchemaInputManifest,
} from "./schema-parity-inputs";

const directories: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "parity-input-pin-"));
  directories.push(root);
  const web = join(root, "apps/web");
  mkdirSync(join(web, "src/lib/db"), { recursive: true });
  writeFileSync(
    join(web, "drizzle.config.ts"),
    'export default {schema:["./src/schema.ts"]};',
  );
  writeFileSync(
    join(web, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { moduleResolution: "Bundler", module: "ESNext" },
    }),
  );
  writeFileSync(
    join(web, "src/schema.ts"),
    'export { input } from "./dependency";',
  );
  writeFileSync(join(web, "src/dependency.ts"), "export const input = 1;");
  writeFileSync(
    join(web, "src/lib/db/schema-parity-untracked.ts"),
    "export const version = 1;",
  );
  return web;
}
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("independent schema generation input pins", () => {
  it("pins configured schemas, local transitive imports and untracked tool source without Git", () => {
    const web = fixture();
    const manifest = captureSchemaInputManifest(web, { extraInputs: [] });
    expect(manifest.schemas).toEqual([join(web, "src/schema.ts")]);
    expect(
      manifest.files.some((file) => file.path.endsWith("src/dependency.ts")),
    ).toBe(true);
    expect(
      manifest.files.some((file) =>
        file.path.endsWith("schema-parity-untracked.ts"),
      ),
    ).toBe(true);
    expect(() => assertSchemaInputsUnchanged(manifest, web)).not.toThrow();
    writeFileSync(join(web, "src/dependency.ts"), "export const input = 2;");
    expect(() => assertSchemaInputsUnchanged(manifest, web)).toThrow(
      "generation input changed",
    );
  });

  it("detects a new tool input but permits unrelated application work", () => {
    const web = fixture();
    const manifest = captureSchemaInputManifest(web, { extraInputs: [] });
    writeFileSync(
      join(web, "src/unrelated-publishing-worker.ts"),
      "export const work = true;",
    );
    expect(() => assertSchemaInputsUnchanged(manifest, web)).not.toThrow();
    writeFileSync(
      join(web, "src/lib/db/schema-parity-added.ts"),
      "export const added = true;",
    );
    expect(() => assertSchemaInputsUnchanged(manifest, web)).toThrow(
      "tool input set changed",
    );
  });

  it("pins a workspace runtime export even when TypeScript resolves a separate declaration", () => {
    const web = fixture();
    const workspace = join(web, "../../packages/pinned");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(join(web, "node_modules/@repo"), { recursive: true });
    writeFileSync(
      join(workspace, "package.json"),
      JSON.stringify({
        name: "@repo/pinned",
        exports: { ".": { types: "./types.d.ts", default: "./runtime.ts" } },
      }),
    );
    writeFileSync(
      join(workspace, "types.d.ts"),
      "export declare const input: number;",
    );
    writeFileSync(join(workspace, "runtime.ts"), "export const input = 1;");
    symlinkSync(workspace, join(web, "node_modules/@repo/pinned"), "dir");
    writeFileSync(
      join(web, "src/schema.ts"),
      'export {input} from "@repo/pinned";',
    );
    const manifest = captureSchemaInputManifest(web, { extraInputs: [] });
    expect(
      manifest.files.some((file) =>
        file.path.endsWith("packages/pinned/runtime.ts"),
      ),
    ).toBe(true);
    writeFileSync(join(workspace, "runtime.ts"), "export const input = 2;");
    expect(() => assertSchemaInputsUnchanged(manifest, web)).toThrow(
      "generation input changed",
    );
  });

  it("fails closed when schema inputs are dynamic or a local dependency cannot be resolved", () => {
    const web = fixture();
    writeFileSync(
      join(web, "drizzle.config.ts"),
      "export default {schema:discoverSchemas()};",
    );
    expect(() => captureSchemaInputManifest(web, { extraInputs: [] })).toThrow(
      "dynamic schema configuration",
    );
    writeFileSync(
      join(web, "drizzle.config.ts"),
      'export default {schema:["./src/schema.ts"]};',
    );
    writeFileSync(
      join(web, "src/schema.ts"),
      'export { missing } from "./missing";',
    );
    expect(() => captureSchemaInputManifest(web, { extraInputs: [] })).toThrow(
      "unresolved local generation input",
    );
  });
});
