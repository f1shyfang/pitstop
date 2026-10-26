import { describe, expect, it, vi } from "vitest";
import {
  createPreflightedRuntime,
  runtimeEnvelopeDigest,
} from "./canonical-runtime";

const postgresImportAttempt = vi.hoisted(() => vi.fn());
vi.mock("postgres", () => {
  postgresImportAttempt();
  return { default: vi.fn() };
});

describe("canonical runtime gate", () => {
  it("rejects caller-fabricated missing-proof summaries before driver construction", async () => {
    postgresImportAttempt.mockClear();
    const evidence = { missingProofs: [] } as never;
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
          envelopeSha256: "b".repeat(64),
          envelopeCanonicalSha256: "c".repeat(64),
        },
      }),
    ).rejects.toThrow(/evidence brand is absent/);
    expect(postgresImportAttempt).not.toHaveBeenCalled();
  });

  it("rejects an unbranded bundle even when its caller claims references are complete", async () => {
    postgresImportAttempt.mockClear();
    await expect(
      createPreflightedRuntime({
        repoRoot: "/repo",
        webRoot: "/repo/apps/web",
        databaseUrl: "postgres://user@127.0.0.1:55432/db",
        preflight: {
          grant: { mode: "fresh" } as never,
          envelope: {} as never,
          evidence: { missingProofs: [] } as never,
          grantSha256: "a".repeat(64),
          envelopeSha256: "b".repeat(64),
          envelopeCanonicalSha256: "c".repeat(64),
        },
      }),
    ).rejects.toThrow(/evidence brand is absent/);
    expect(postgresImportAttempt).not.toHaveBeenCalled();
  });

  it("uses a stable digest for runtime envelopes", () => {
    expect(runtimeEnvelopeDigest({ b: 2, a: 1 })).toBe(
      runtimeEnvelopeDigest({ a: 1, b: 2 }),
    );
  });
});
