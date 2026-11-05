import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("pinned current competitor recovery source", () => {
  it("matches the runtime manifest to the exact source bytes", async () => {
    const manifest = JSON.parse(
      await readFile(
        new URL("./pilot-competitor-recovery-source.json", import.meta.url),
        "utf8",
      ),
    ) as { protocol: string; path: string; sha256: string };
    const source = await readFile(
      new URL("./pilot-competitor-recovery-source.ts", import.meta.url),
    );

    expect(manifest.protocol).toBe("intelligence.competitors.current.v1");
    expect(manifest.path).toBe(
      "src/modules/intelligence/infrastructure/pilot-competitor-recovery-source.ts",
    );
    expect(createHash("sha256").update(source).digest("hex")).toBe(
      manifest.sha256,
    );
  });
});
