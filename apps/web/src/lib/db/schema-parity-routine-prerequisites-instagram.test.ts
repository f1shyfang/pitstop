import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  type ParityExtensionPrerequisite,
  type ParityRoutinePrerequisite,
  projectParityRoutineDefinition,
  validateParityExtensionPrerequisite,
  validateParityRoutineInventory,
  validateParityRoutinePrerequisites,
} from "./schema-parity-routine-prerequisites";

interface CapturedRoutine {
  signature: string;
  definition: string;
  prosrc: string;
  result: string;
  provolatile: string;
  proparallel: string;
  proisstrict: boolean;
  language: string;
  prosecdef: boolean;
  proconfig: string[] | null;
  namespace: string;
  extension: string | null;
  extension_version: string | null;
  extension_namespace: string | null;
  probin: string | null;
}
const captured: {
  expressionDependencies: CapturedRoutine[];
  transitiveReceiptHelpers: CapturedRoutine[];
} = JSON.parse(
  readFileSync(
    new URL("./routine-prerequisites.fixture.json", import.meta.url),
    "utf8",
  ),
);
const convert = (r: CapturedRoutine): ParityRoutinePrerequisite => ({
  signature: r.signature,
  definition: r.definition,
  body: r.prosrc,
  result: r.result,
  volatility: r.provolatile,
  parallel: r.proparallel,
  strict: r.proisstrict,
  language: r.language,
  security_definer: r.prosecdef,
  configuration: r.proconfig,
});
const all: ParityRoutinePrerequisite[] = [
  ...captured.expressionDependencies.filter(
    (r: CapturedRoutine) => r.namespace !== "public",
  ),
  ...captured.transitiveReceiptHelpers,
].map(convert);
const external = captured.expressionDependencies.find(
  (r: CapturedRoutine) => r.namespace === "public",
);
if (!external) throw new Error("captured_extension_metadata_missing");
const digest: ParityExtensionPrerequisite = {
  ...convert(external),
  namespace: external.namespace,
  extension: external.extension,
  extension_version: external.extension_version,
  extension_namespace: external.extension_namespace,
  library: external.probin,
  symbol: external.prosrc,
};
const shape = "publishing_instagram_provider_receipt_shape(text, text, jsonb)",
  target = `parity_model_${"a".repeat(32)}`;
describe("six closed custom routines and one existing extension function", () => {
  it("accepts the actual six native declarations and requires both named PLPGSQL transitive helpers", () => {
    expect(all).toHaveLength(6);
    expect(() =>
      validateParityRoutinePrerequisites(all, [shape]),
    ).not.toThrow();
    for (const name of [
      "publishing_instagram_exact_object",
      "publishing_instagram_id_array",
    ])
      expect(() =>
        validateParityRoutinePrerequisites(
          all.filter((r) => !r.signature.startsWith(name)),
          [shape],
        ),
      ).toThrow("missing expression/transitive");
  });
  it("preserves absent/old-two prefixes without adding extension prerequisites", () => {
    const old = all.filter(
      (r) =>
        r.signature.startsWith("planning_canonical") ||
        r.signature.startsWith("publishing_pilot_terminal"),
    );
    expect(old).toHaveLength(2);
    expect(() => validateParityRoutinePrerequisites([], [])).not.toThrow();
    expect(() =>
      validateParityRoutinePrerequisites(
        old,
        old.map((r) => r.signature),
      ),
    ).not.toThrow();
  });
  it.each([
    { signature: "digest(bytea, text)", language: "c" },
    { signature: "unreviewed(jsonb)" },
    { signature: "publishing_instagram_id_array(text)" },
  ])("rejects an unknown custom/C routine %j", (change) => {
    expect(() =>
      validateParityRoutinePrerequisites([{ ...all[0], ...change }], []),
    ).toThrow("unhandled routine");
  });
  it.each([
    { language: "sql" },
    { volatility: "v" },
    { parallel: "s" },
    { strict: true },
    { security_definer: true },
    { configuration: ["search_path=public"] },
    { result: "text" },
  ])("rejects shape metadata drift %j", (change) => {
    const rows = all.map((r) =>
      r.signature === shape ? { ...r, ...change } : r,
    );
    expect(() => validateParityRoutinePrerequisites(rows, [shape])).toThrow();
  });
  it("requires actual pgcrypto membership and the exact digest declaration", () => {
    expect(() => validateParityExtensionPrerequisite(digest)).not.toThrow();
    const current = { ...digest, extension_version: "1.4" };
    expect(() =>
      validateParityExtensionPrerequisite(current, "180007"),
    ).not.toThrow();
    for (const version of ["170010", "190000", "18", "18000a"])
      expect(() =>
        validateParityExtensionPrerequisite(current, version),
      ).toThrow();
    for (const change of [
      { strict: false },
      { symbol: "other" },
      { extension_version: "1.5" },
    ])
      expect(() =>
        validateParityExtensionPrerequisite(
          { ...current, ...change },
          "180007",
        ),
      ).toThrow();
  });
  it.each([
    { namespace: "other" },
    { extension: null },
    { extension: "unreviewed" },
    { extension_version: "1.4" },
    { extension_namespace: "other" },
    { signature: "digest(text, text)" },
    { language: "sql" },
    { library: "$libdir/other" },
    { symbol: "other" },
    { body: "other" },
    { strict: false },
    { parallel: "u" },
    { security_definer: true },
    { configuration: ["search_path=public"] },
    { volatility: "v" },
    { result: "text" },
  ])("rejects extension identity/attribute drift %j", (change) => {
    expect(() =>
      validateParityExtensionPrerequisite({ ...digest, ...change }),
    ).toThrow();
  });
  it("projects custom namespaces while preserving the canonical public extension reference", () => {
    const definition =
      "CREATE FUNCTION public.planning_canonical_jsonb(v jsonb) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT public.planning_canonical_jsonb(v),public.digest(convert_to(v::text,'UTF8'),'sha256') $$;";
    const projected = projectParityRoutineDefinition(
      definition,
      "public",
      target,
    );
    expect(projected).toContain(`"${target}".planning_canonical_jsonb`);
    expect(projected).toContain("public.digest(");
    expect(projected).not.toContain(`"${target}".digest`);
  });
  it("never projects a C/extension definition into an owned model or public schema", () => {
    expect(() =>
      projectParityRoutineDefinition(digest.definition, "public", target),
    ).toThrow("never copied");
    expect(() =>
      projectParityRoutineDefinition(all[0].definition, "unowned", target),
    ).toThrow("source namespace");
  });
});

// Regression for model-only recognized routines/overloads hidden by a filter.
describe("exact model prerequisite inventory and identifier projection", () => {
  it("rejects a recognized-name overload before inventory comparison", () => {
    expect(() =>
      validateParityRoutineInventory(
        [
          ...all,
          { ...all[0], signature: "publishing_instagram_id_array(text)" },
        ],
        all,
      ),
    ).toThrow("unhandled routine");
  });
  it("rejects an otherwise valid extra recognized helper in an old-two model", () => {
    const old = all.filter(
      (row) =>
        row.signature.startsWith("planning_canonical") ||
        row.signature.startsWith("publishing_pilot_terminal"),
    );
    const helper = all.find(
      (row) => row.signature === "publishing_instagram_id_array(jsonb)",
    );
    expect(helper).toBeDefined();
    if (!helper) throw new Error("captured_helper_missing");
    expect(() => validateParityRoutineInventory([...old, helper], old)).toThrow(
      "unexpected or missing",
    );
  });
  it("preserves longer identifier suffixes and qualified prefixes during projection", () => {
    const definition =
      'CREATE FUNCTION public.planning_canonical_jsonb(v jsonb) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT public.planning_canonical_jsonb_suffix(v), xpublic.planning_canonical_jsonb(v), "public"."planning_canonical_jsonb_suffix"(v), public.planning_canonical_jsonb (v) $$;';
    const projected = projectParityRoutineDefinition(
      definition,
      "public",
      target,
    );
    expect(projected).toContain("public.planning_canonical_jsonb_suffix(v)");
    expect(projected).toContain("xpublic.planning_canonical_jsonb(v)");
    expect(projected).toContain(
      '"public"."planning_canonical_jsonb_suffix"(v)',
    );
    expect(projected).toContain(`"${target}".planning_canonical_jsonb (v)`);
    expect(projected).not.toContain(
      `"${target}".planning_canonical_jsonb_suffix`,
    );
  });
});
