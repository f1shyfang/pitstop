import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";

const originalDatabaseUrl = process.env.DATABASE_URL;
afterEach(() => {
  vi.unstubAllGlobals();
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
});
describe("actual default local-capacity bundle cold composition", () => {
  it("does not open a database or network to report local producer wiring", async () => {
    delete process.env.DATABASE_URL;
    const network = vi.fn(() => {
      throw new Error("No network during metadata composition");
    });
    vi.stubGlobal("fetch", network);
    const { getAdvertisingPilotCapacityBinding } = await import(
      "./pilot-capacity-composition"
    );
    const binding = getAdvertisingPilotCapacityBinding();
    expect(Object.isFrozen(binding)).toBe(true);
    expect(Object.isFrozen(binding.lifecycle)).toBe(true);
    expect(binding.collector.id).toBe("advertising.campaigns.v1");
    const source = await readFile(
      new URL("./pilot-capacity-evidence.ts", import.meta.url),
    );
    expect(binding.collector.sourceHash).toBe(
      createHash("sha256").update(source).digest("hex"),
    );
    expect(binding.readDefaultProducerBindings()).toEqual([
      {
        meter: "advertising.campaigns",
        producer: "advertising",
        wiring: { state: "bound", protocol: "advertising-pilot-owner-v1" },
        readiness: { state: "ready" },
      },
    ]);
    expect(network).not.toHaveBeenCalled();
    expect(
      Object.keys(binding.readDefaultProducerBindings()[0] ?? {}).sort(),
    ).toEqual(["meter", "producer", "readiness", "wiring"]);
  });
});
