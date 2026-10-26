import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CANONICAL_MIGRATIONS, sha256 } from "./manifest";
import {
  assessUnsupportedSemantics,
  buildUnsupportedSemanticsSpec,
  type CanonicalFileEvidence,
} from "./unsupported-semantics";

const REQUIRED_FILES = [
  "0002_identity_foundation.sql",
  "0005_planning.sql",
  "0007_publishing.sql",
  "0008_advertising.sql",
  "0009_performance.sql",
  "0010_billing.sql",
];

async function canonicalEvidence(): Promise<
  Record<string, CanonicalFileEvidence>
> {
  const root = resolve(import.meta.dirname, "../../drizzle");
  const evidence: Record<string, CanonicalFileEvidence> = {};
  for (const file of REQUIRED_FILES) {
    const contents = await readFile(resolve(root, file), "utf8");
    evidence[file] = { contents, sha256: sha256(contents) };
  }
  return evidence;
}

describe("SQL-only semantics inventory specification", () => {
  it("binds every minimum ledger item to its canonical introduction and exact SQL bytes", async () => {
    const files = await canonicalEvidence();
    const spec = buildUnsupportedSemanticsSpec(files);
    expect(spec).toHaveLength(11);
    for (const entry of spec) {
      const canonical = CANONICAL_MIGRATIONS.find(
        ([file]) => file === entry.migration,
      );
      expect(entry.migrationSha256).toBe(canonical?.[1]);
      expect(entry.introductionPrefix).toBe(
        Number.parseInt(entry.migration.slice(0, 4), 10),
      );
      expect(files[entry.migration].contents).toContain(entry.statement);
      expect(entry.object).toBeTruthy();
      expect(entry.catalogRequirement).toBeTruthy();
      expect(entry.behavioralProof).toBeTruthy();
      expect(entry.preservationRule).toBeTruthy();
    }
    expect(spec.find(({ id }) => id === "pgcrypto-extension")).toMatchObject({
      migration: "0009_performance.sql",
      object: "extension pgcrypto",
    });
    expect(
      spec
        .filter(({ id }) => id.startsWith("trigger-advertising_"))
        .map(({ id }) => id),
    ).toHaveLength(4);
  });

  it("rejects missing or altered canonical evidence rather than emitting a partial ledger", async () => {
    const files = await canonicalEvidence();
    const missing = { ...files };
    delete missing["0010_billing.sql"];
    expect(() => buildUnsupportedSemanticsSpec(missing)).toThrow(
      /Missing canonical SQL/,
    );
    files["0008_advertising.sql"] = {
      ...files["0008_advertising.sql"],
      contents: `${files["0008_advertising.sql"].contents}\n-- changed`,
    };
    expect(() => buildUnsupportedSemanticsSpec(files)).toThrow(/hash mismatch/);
  });

  it("marks routine bodies and extension membership missing when A2 did not capture them", async () => {
    const spec = buildUnsupportedSemanticsSpec(await canonicalEvidence());
    const assessments = assessUnsupportedSemantics(spec, {
      constraints: [
        {
          schema: "public",
          table_name: "identity_workspaces",
          name: "identity_workspaces_owner_membership_fk",
          kind: "f",
          columns: ["id", "owner_user_id"],
          target: "public.identity_memberships",
          target_columns: ["workspace_id", "user_id"],
          deferrable: true,
          initially_deferred: true,
          validated: true,
        },
      ],
      extensions: [
        { name: "pgcrypto", version: "1.4", schema: "public" },
        { name: "plpgsql", version: "1.0", schema: "pg_catalog" },
      ],
      triggers: [],
    });
    expect(
      assessments.find(({ id }) => id === "identity-owner-membership-deferred")
        ?.status,
    ).toBe("catalog-observed");
    expect(
      assessments.find(({ id }) => id === "planning-canonical-jsonb")
        ?.missingEvidence,
    ).toContain("catalog.routines definitions are absent");
    expect(
      assessments.find(({ id }) => id === "pgcrypto-extension")
        ?.missingEvidence,
    ).toContain("extension-owned object membership was not captured");
    expect(
      assessments.every(({ missingEvidence }) =>
        missingEvidence.some((item) =>
          item.startsWith("behavioral proof not run:"),
        ),
      ),
    ).toBe(true);
  });
});
