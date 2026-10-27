import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  readRootWholefileGrant,
  runWholefileNegativeControl,
  runWholefilePrefixConstruction,
  runWholefileRollbackObservation,
} from "./canonical-wholefile-fixture";

const enabled =
  process.env.SLOWLANE_WHOLEFILE_NATIVE_MODE === "root-issued-single-phase";

describe("Stage C whole-file PostgreSQL observations", () => {
  it.skipIf(!enabled)(
    "runs one exact root-granted phase on its reserved target",
    async () => {
      const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
      const webRoot = resolve(repoRoot, "apps/web");
      const grantPath = process.env.SLOWLANE_WHOLEFILE_GRANT_PATH;
      const connectionString = process.env.SLOWLANE_WHOLEFILE_CONNECTION_URL;
      if (!grantPath || !connectionString)
        throw new Error(
          "explicit root phase grant path and dedicated connection URL are required",
        );
      const input = {
        repoRoot,
        webRoot,
        connectionString,
        grantPath,
      };
      const rootGrant = await readRootWholefileGrant({ repoRoot, grantPath });
      const result =
        rootGrant.grant.phase === "prefix-construction"
          ? await runWholefilePrefixConstruction(input)
          : rootGrant.grant.phase === "rollback-observation"
            ? await runWholefileRollbackObservation(input)
            : await runWholefileNegativeControl(input);
      expect(result.metadataAdmission).toBe(false);
      expect(result.rootRatified).toBe(false);
      expect(result.status).not.toBe("HOLD");
    },
    900_000,
  );
});
