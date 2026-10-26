import { defineConfig } from "drizzle-kit";
import { assertLocalConnectionUrl } from "./local-guard";
import { assertWorkRelativePath } from "./paths";

const url = process.env.SLOWLANE_METADATA_DATABASE_URL;
if (!url) {
  throw new Error(
    "Set SLOWLANE_METADATA_DATABASE_URL from the explicitly granted local database manifest",
  );
}
assertLocalConnectionUrl(url);
const output =
  process.env.SLOWLANE_METADATA_OUTPUT_DIR ??
  "./scripts/recovery/.work/tool-output";
const safeOutput = assertWorkRelativePath(process.cwd(), output);

export default defineConfig({
  schema: [
    "./src/modules/users/infrastructure/schema.ts",
    "./src/modules/identity/infrastructure/schema.ts",
    "./src/modules/billing/infrastructure/schema.ts",
    "./src/modules/brand/infrastructure/schema.ts",
    "./src/modules/brand/infrastructure/media-schema.ts",
    "./src/modules/intelligence/infrastructure/schema.ts",
    "./src/modules/planning/infrastructure/schema.ts",
    "./src/modules/creative/infrastructure/schema.ts",
    "./src/modules/publishing/infrastructure/schema.ts",
    "./src/modules/advertising/infrastructure/schema.ts",
    "./src/modules/performance/infrastructure/schema.ts",
    "./src/modules/provisioning/infrastructure/schema.ts",
  ],
  out: safeOutput,
  dialect: "postgresql",
  dbCredentials: { url },
});
