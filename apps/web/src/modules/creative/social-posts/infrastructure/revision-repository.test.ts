import { expect, it } from "vitest";
import type { Revision } from "../domain/revisions";
import { context } from "../testing/fixtures";
import { assertGeneratedSet } from "./revision-repository";

it("requires three independent siblings in the exact same generation context", () => {
  const saved = context();
  const rows: Revision[] = ["a", "b", "c"].map((id) => ({
    id,
    variantId: id,
    body: id,
    parentId: null,
    origin: "generated",
    workspaceId: saved.brief.workspaceId,
    setId: "set",
    context: saved,
  }));
  expect(() => assertGeneratedSet(rows)).not.toThrow();
  for (const bad of [
    rows.slice(1),
    [rows[1], rows[1], rows[2]],
    rows.map((r, i) => (i ? r : { ...r, setId: "second" })),
    rows.map((r, i) => (i ? r : { ...r, context: context({ id: "other" }) })),
  ]) {
    expect(() => assertGeneratedSet(bad)).toThrow("INVALID_OUTPUT_SET");
  }
});
