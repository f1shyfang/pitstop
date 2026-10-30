import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { createCreativePilotStorageOpeningCollector } from "./pilot-storage-opening";

it("pins the exact production storage collector source", async () => {
  const source = await readFile(
    new URL("./pilot-storage-opening.ts", import.meta.url),
  );
  expect(createCreativePilotStorageOpeningCollector().sourceHash).toBe(
    createHash("sha256").update(source).digest("hex"),
  );
});
