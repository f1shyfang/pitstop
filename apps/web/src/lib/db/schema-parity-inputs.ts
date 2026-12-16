import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, globSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import ts from "typescript";

export interface SchemaInputManifest {
  version: 1;
  schemas: string[];
  tools: string[];
  files: Array<{ path: string; sha256: string; bytes: number }>;
  sha256: string;
}
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const metadataToolPattern = "src/lib/db/schema-parity*.ts";

/** Pin generation inputs, independently of Git tracking state or diff size. */
export function captureSchemaInputManifest(
  web: string,
  options: { extraInputs?: string[]; includeTools?: boolean } = {},
): SchemaInputManifest {
  const root = resolve(web, "../..");
  const files = new Map<string, string>();
  const read = (path: string) => {
    const actual = realpathSync(path);
    const existing = files.get(actual);
    if (existing !== undefined) return existing;
    const contents = readFileSync(actual, "utf8");
    files.set(actual, contents);
    return contents;
  };
  const configuration = join(web, "drizzle.config.ts");
  const parsed = ts.createSourceFile(
    configuration,
    read(configuration),
    ts.ScriptTarget.Latest,
    true,
  );
  const schemaArrays: string[][] = [];
  const inspect = (node: ts.Node) => {
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(parsed) === "schema"
    ) {
      assert(
        ts.isArrayLiteralExpression(node.initializer),
        "dynamic schema configuration needs an explicit input resolver",
      );
      schemaArrays.push(
        node.initializer.elements.map((element) => {
          assert(
            ts.isStringLiteral(element),
            "nonliteral schema input is not pinned",
          );
          return resolve(web, element.text);
        }),
      );
    }
    ts.forEachChild(node, inspect);
  };
  inspect(parsed);
  assert.equal(
    schemaArrays.length,
    1,
    "expected one explicit Drizzle schema union",
  );
  const schemas = schemaArrays[0];
  assert(schemas.length > 0);
  const tsconfig = join(web, "tsconfig.json");
  const compiler = ts.readConfigFile(tsconfig, read);
  assert(!compiler.error, "cannot read source resolution configuration");
  const resolvedCompiler = ts.parseJsonConfigFileContent(
    compiler.config,
    ts.sys,
    web,
  );
  assert(
    !resolvedCompiler.errors.length,
    "cannot resolve source compiler options",
  );
  // Current repository config has no extends. Fail closed rather than leave a
  // future inherited alias configuration outside the manifest.
  assert(
    !compiler.config.extends,
    "inherited tsconfig requires explicit input pinning",
  );
  const visited = new Set<string>();
  const visit = (path: string) => {
    const actual = realpathSync(path);
    if (visited.has(actual)) return;
    visited.add(actual);
    const contents = read(actual);
    if (actual.endsWith(".json")) return;
    const source = ts.createSourceFile(
      actual,
      contents,
      ts.ScriptTarget.Latest,
      true,
    );
    const dependency = (specifier: string) => {
      const resolved = ts.resolveModuleName(
        specifier,
        actual,
        resolvedCompiler.options,
        ts.sys,
      ).resolvedModule;
      const targets = new Set<string>();
      if (resolved) targets.add(realpathSync(resolved.resolvedFileName));
      try {
        const runtime = createRequire(actual).resolve(specifier);
        if (isAbsolute(runtime)) targets.add(realpathSync(runtime));
      } catch {
        // TS path aliases and extensionless TS imports are resolved above.
      }
      if (!targets.size) {
        assert(
          !specifier.startsWith(".") &&
            !specifier.startsWith("@/") &&
            !specifier.startsWith("@repo/"),
          `unresolved local generation input ${specifier}`,
        );
        return;
      }
      for (const target of targets) {
        if (target.split("/").includes("node_modules")) continue;
        visit(target);
      }
    };
    const imports = (node: ts.Node) => {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      )
        dependency(node.moduleSpecifier.text);
      if (
        ts.isCallExpression(node) &&
        node.arguments.length === 1 &&
        ts.isStringLiteral(node.arguments[0]) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) &&
            node.expression.text === "require"))
      )
        dependency(node.arguments[0].text);
      ts.forEachChild(node, imports);
    };
    imports(source);
  };
  visit(configuration);
  for (const schema of schemas) visit(schema);
  const tools =
    options.includeTools === false
      ? []
      : [...globSync(metadataToolPattern, { cwd: web })]
          .map((path) => resolve(web, path))
          .sort();
  for (const tool of tools) read(tool);
  const extras = options.extraInputs ?? [
    join(web, "scripts/drizzle-bigint-json.cjs"),
    join(web, "src/test/native-database-allocation.ts"),
    join(web, "package.json"),
    join(root, "package.json"),
    join(root, "pnpm-lock.yaml"),
    join(web, "node_modules/drizzle-kit/bin.cjs"),
    join(web, "node_modules/drizzle-kit/package.json"),
    join(web, "node_modules/drizzle-orm/package.json"),
  ];
  for (const input of extras) read(input);
  // Workspace package export maps also determine the actual imported source.
  for (const path of [...files.keys()]) {
    let folder = dirname(path);
    while (
      folder !== dirname(folder) &&
      !folder.split("/").includes("node_modules")
    ) {
      if (existsSync(join(folder, "package.json"))) {
        read(join(folder, "package.json"));
        break;
      }
      folder = dirname(folder);
    }
  }
  const entries = [...files]
    .map(([path, contents]) => ({
      path,
      sha256: hash(contents),
      bytes: Buffer.byteLength(contents),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
  const record = {
    version: 1 as const,
    schemas: schemas.map((path) => realpathSync(path)),
    tools: tools.map((path) => realpathSync(path)),
    files: entries,
  };
  assertSchemaInputsUnchanged(record, web, options.includeTools !== false);
  return { ...record, sha256: hash(JSON.stringify(record)) };
}

export function assertSchemaInputsUnchanged(
  manifest: Omit<SchemaInputManifest, "sha256">,
  web: string,
  includeTools = true,
) {
  for (const file of manifest.files)
    assert.equal(
      hash(readFileSync(file.path, "utf8")),
      file.sha256,
      `generation input changed during verification: ${relative(web, file.path)}`,
    );
  if (includeTools) {
    const tools = [...globSync(metadataToolPattern, { cwd: web })]
      .map((path) => realpathSync(resolve(web, path)))
      .sort();
    assert.deepEqual(
      tools,
      [...manifest.tools].sort(),
      "metadata tool input set changed during verification",
    );
  }
}
