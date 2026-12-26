import { expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import type { Revision } from "../domain/revisions";
import { context } from "../testing/fixtures";
import {
  assertGeneratedSet,
  loadRunVariant,
  projectRunVariant,
} from "./revision-repository";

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

it("distinguishes a superseded slot from missing or mismatched publication evidence", async () => {
  const where = vi.fn();
  const tx = {
    select: () => ({ from: () => ({ where }) }),
  } as unknown as AppTx;
  const args = [tx, "workspace", "set", "original", "revision"] as const;
  const original = [{ variantId: "set:1" }];
  const adopted = [{ id: "new-head", contextId: "recovery" }];
  where
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce(adopted)
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce(adopted);
  await expect(projectRunVariant(...args)).rejects.toThrow("REVISION_CONFLICT");
  await expect(projectRunVariant(...args)).rejects.toThrow("REVISION_CONFLICT");
  expect(await projectRunVariant(...args)).toBeNull();
  await expect(loadRunVariant(...args)).rejects.toThrow("REVISION_CONFLICT");
  expect(where).toHaveBeenCalledTimes(7);
});
