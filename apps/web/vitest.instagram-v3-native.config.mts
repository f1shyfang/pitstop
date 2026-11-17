import { createRequire } from "node:module";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { instagramObservationHooks } from "./test-harness/publishing-v3/observation-hooks.mjs";

// This explicit suite is not collected by the ordinary *.test.ts test config.
// Missing native allocation is an error, never a green skipped native run.
if (
  process.env.INSTAGRAM_V3_NATIVE !== "1" ||
  !process.env.PILOT_CREATIVE_TEST_DATABASE_URL ||
  !process.env.NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST ||
  !process.env.INSTAGRAM_NATIVE_EVIDENCE_DIR
)
  throw new Error(
    "use_explicit_instagram_native_runner_with_owned_allocation_and_evidence",
  );
const localWebRoot = fileURLToPath(new URL("./", import.meta.url));
const webRoot = process.env.INSTAGRAM_NATIVE_WEB_ROOT ?? localWebRoot;
if (!isAbsolute(webRoot))
  throw new Error("actual_native_web_root_must_be_absolute");
const require = createRequire(join(webRoot, "package.json"));
const packages = new Set([
  "@aws-sdk/client-s3",
  "@js-temporal/polyfill",
  "zod",
  "react",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
  "react-dom",
  "react-dom/client",
  "react-dom/test-utils",
  "@testing-library/react",
]);
export default defineConfig({
  root: webRoot,
  resolve: {
    alias: {
      "@": join(webRoot, "src"),
      "server-only": join(webRoot, "src/test/server-only.ts"),
    },
  },
  plugins: [
    {
      name: "actual-web-package-resolution-only",
      enforce: "pre",
      resolveId(source) {
        if (packages.has(source)) return require.resolve(source);
        if (source === "@clerk/nextjs/server")
          return join(
            webRoot,
            "node_modules/@clerk/nextjs/dist/esm/server/index.js",
          );
      },
    },
    instagramObservationHooks(
      join(
        webRoot,
        "src/modules/publishing/infrastructure/instagram-publication-authority.ts",
      ),
    ),
  ],
  test: {
    environment: "node",
    maxWorkers: 1,
    fileParallelism: false,
    testTimeout: 15000,
    hookTimeout: 120000,
    passWithNoTests: false,
    include: [join(localWebRoot, "test-harness/publishing-v3/*.native.ts")],
  },
});
