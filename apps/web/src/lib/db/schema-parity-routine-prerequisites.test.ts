import { describe, expect, it } from "vitest";
import {
  type ParityRoutinePrerequisite,
  projectParityRoutineDefinition,
  validateParityRoutinePrerequisites,
} from "./schema-parity-routine-prerequisites";

const planning: ParityRoutinePrerequisite = {
  signature: "planning_canonical_jsonb(jsonb)",
  definition:
    "CREATE FUNCTION public.planning_canonical_jsonb(value jsonb) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT public.planning_canonical_jsonb(value) $$;",
  body: "SELECT public.planning_canonical_jsonb(value)",
  result: "text",
  volatility: "i",
  parallel: "s",
  language: "sql",
  security_definer: false,
  configuration: null,
};
const publishing: ParityRoutinePrerequisite = {
  ...planning,
  signature:
    "publishing_pilot_terminal_semantics(text, text, text, uuid, text)",
  result: "boolean",
  parallel: "u",
};
describe("closed native expression routine prerequisites", () => {
  it("allows absent early-prefix routines and both exact current signatures", () => {
    expect(() => validateParityRoutinePrerequisites([], [])).not.toThrow();
    expect(() =>
      validateParityRoutinePrerequisites([planning], [planning.signature]),
    ).not.toThrow();
    expect(() =>
      validateParityRoutinePrerequisites(
        [planning, publishing],
        [planning.signature, publishing.signature],
      ),
    ).not.toThrow();
  });
  it("rejects unhandled functions, overloads and missing definitions", () => {
    expect(() =>
      validateParityRoutinePrerequisites([planning], ["unknown_check(text)"]),
    ).toThrow("unhandled expression");
    expect(() =>
      validateParityRoutinePrerequisites(
        [{ ...planning, signature: "planning_canonical_jsonb(text)" }],
        [],
      ),
    ).toThrow("unhandled routine");
    expect(() =>
      validateParityRoutinePrerequisites([], [planning.signature]),
    ).toThrow("missing expression");
    expect(() =>
      validateParityRoutinePrerequisites([planning, planning], []),
    ).toThrow("ambiguous");
  });
  it("rejects return-type, volatile, language and security changes", () => {
    for (const change of [
      { result: "jsonb" },
      { volatility: "v" },
      { language: "plpgsql" },
      { security_definer: true },
    ])
      expect(() =>
        validateParityRoutinePrerequisites(
          [{ ...planning, ...change }],
          [planning.signature],
        ),
      ).toThrow();
  });
  it("projects exact namespace references only into an owned model schema", () => {
    const target = `parity_model_${"a".repeat(32)}`;
    expect(
      projectParityRoutineDefinition(planning.definition, "public", target),
    ).toBe(planning.definition.replaceAll("public.", `"${target}".`));
    expect(() =>
      projectParityRoutineDefinition(planning.definition, "public", "public"),
    ).toThrow("owned model");
    expect(() =>
      projectParityRoutineDefinition(planning.definition, "unowned", target),
    ).toThrow("source namespace");
  });
});
