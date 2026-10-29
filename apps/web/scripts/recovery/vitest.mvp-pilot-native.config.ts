import { lstat, mkdir, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { defineConfig } from "vitest/config";

const webRoot = resolve(import.meta.dirname, "../..");
const repositoryRoot = resolve(webRoot, "../..");

async function privateDirectory(path: string): Promise<void> {
  const info = await lstat(path);
  if (info.isSymbolicLink() || !info.isDirectory() || (info.mode & 0o077) !== 0)
    throw new Error("MVP pilot cache parent must be a private, symlink-free directory");
}

async function prepareRunCache(): Promise<string> {
  const root = await realpath(repositoryRoot);
  if (await realpath(webRoot) !== resolve(root, "apps/web"))
    throw new Error("MVP pilot Vitest checkout path is not canonical");
  const grantValue = process.env.MVP_PILOT_TEST_GRANT_FILE;
  if (!grantValue)
    throw new Error("MVP pilot native config is unrun without the Root grant file");
  const grantPath = isAbsolute(grantValue) ? resolve(grantValue) : resolve(root, grantValue);
  const grantRelative = relative(root, grantPath).split(sep).join("/");
  if (!/^\.work\/mvp-pilot-test\/authority\/pilot-[a-z0-9][a-z0-9-]{0,47}\.json$/.test(grantRelative))
    throw new Error("MVP pilot grant path is outside the fixed private authority directory");

  let cursor = root;
  for (const part of grantRelative.split("/").slice(0, -1)) {
    cursor = resolve(cursor, part);
    await privateDirectory(cursor);
  }
  const grantInfo = await lstat(grantPath);
  if (!grantInfo.isFile() || grantInfo.isSymbolicLink() || (grantInfo.mode & 0o777) !== 0o600)
    throw new Error("MVP pilot grant must be a mode-0600 regular file");
  if (grantInfo.size <= 0 || grantInfo.size > 4 * 1024 * 1024)
    throw new Error("MVP pilot grant metadata file has an invalid size");
  let grantMetadata: unknown;
  try {
    grantMetadata = JSON.parse((await readFile(grantPath)).toString("utf8"));
  } catch {
    throw new Error("MVP pilot grant metadata is not valid JSON");
  }
  if (!grantMetadata || typeof grantMetadata !== "object" || Array.isArray(grantMetadata))
    throw new Error("MVP pilot grant metadata must be an object");
  const runId = (grantMetadata as Record<string, unknown>).runId;
  const purpose = (grantMetadata as Record<string, unknown>).purpose;
  const pathRunId = grantRelative.slice(".work/mvp-pilot-test/authority/".length, -".json".length);
  if (runId !== pathRunId || !["mvp-pilot-native-b1", "mvp-pilot-native-b2"].includes(String(purpose)))
    throw new Error("MVP pilot cache requires matching native grant run metadata");

  const outputRoot = resolve(root, ".work/mvp-pilot-test");
  const cacheRoot = resolve(outputRoot, "cache");
  const previousUmask = process.umask();
  process.umask(previousUmask | 0o077);
  try {
    await privateDirectory(cacheRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await mkdir(cacheRoot, { mode: 0o700 });
    await privateDirectory(cacheRoot);
  }
  const cacheRun = resolve(cacheRoot, runId);
  await mkdir(cacheRun, { mode: 0o700 });
  await privateDirectory(cacheRun);
  const viteCache = resolve(cacheRun, "vite-cache");
  await mkdir(viteCache, { mode: 0o700 });
  await privateDirectory(viteCache);
  return viteCache;
}

export default defineConfig(async () => ({
  root: webRoot,
  cacheDir: await prepareRunCache(),
  resolve: {
    alias: {
      "@": resolve(webRoot, "src"),
      "server-only": resolve(webRoot, "node_modules/server-only/empty.js"),
    },
  },
  test: {
    include: [
      "src/modules/billing/infrastructure/pilot.postgres.integration.test.ts",
      "src/modules/identity/application/pilot-enrollment.postgres.integration.test.ts",
    ],
    environment: "node",
    testTimeout: 300_000,
    hookTimeout: 300_000,
    maxWorkers: 1,
    fileParallelism: false,
    isolate: true,
  },
}));
