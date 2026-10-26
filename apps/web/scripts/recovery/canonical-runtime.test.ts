import { describe, expect, it, vi } from "vitest";
import {
  createPreflightedRuntime,
  runtimeEnvelopeDigest,
} from "./canonical-runtime";

describe("canonical runtime gate", () => {
  it("does not reach driver construction when independently ratified evidence is missing", async () => {
    const importDriver = vi.fn(async () => ({ default: vi.fn() }));
    const evidence = {
      missingProofs: ["genuine empty-prefix reference"],
    } as never;
    await expect(
      createPreflightedRuntime({
        repoRoot: "/repo",
        webRoot: "/repo/apps/web",
        databaseUrl: "postgres://user@127.0.0.1:55432/db",
        preflight: {
          grant: { mode: "fresh" } as never,
          envelope: {} as never,
          evidence,
          grantSha256: "a".repeat(64),
        },
        importDriver,
      }),
    ).rejects.toThrow(/genuine empty-prefix reference/);
    expect(importDriver).not.toHaveBeenCalled();
  });

  it("uses a stable digest for runtime envelopes", () => {
    expect(runtimeEnvelopeDigest({ b: 2, a: 1 })).toBe(
      runtimeEnvelopeDigest({ a: 1, b: 2 }),
    );
  });
});
