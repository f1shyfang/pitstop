import { defineConfig } from "vitest/config";

const root =
  "/home/micha/.cache/slowlane-backend-acceptance-20261116/proposals/instagram-phase1-fixed-clock";
const repo = "/home/micha/dev/fastlane-backend-acceptance-20261115/apps/web";
const legacy = `${repo}/src/modules/publishing/infrastructure/providers/instagram.ts`;
export default defineConfig({
  plugins:
    process.env.INSTAGRAM_PHASE1_OVERLAY === "true"
      ? [
          {
            name: "external-proposal-only-legacy-public-evidence-replacement",
            enforce: "pre",
            transform(code: string, id: string) {
              if (id.split("?")[0] !== legacy) return;
              const marker = "export async function instagramPublicEvidence(";
              if (code.split(marker).length !== 2)
                throw new Error("exact_legacy_function_expected");
              return {
                code:
                  code.slice(0, code.indexOf(marker)) +
                  `export { legacyInstagramPublicEvidence as instagramPublicEvidence } from "${root}/instagram-public-evidence.ts";\n`,
                map: null,
              };
            },
          },
        ]
      : [],
  resolve: {
    alias: {
      "@": `${repo}/src`,
      "server-only": `${repo}/src/test/server-only.ts`,
    },
  },
  test: {
    root,
    include: ["*.test.ts"],
    environment: "node",
    maxWorkers: 1,
    testTimeout: 5000,
    passWithNoTests: false,
  },
});
