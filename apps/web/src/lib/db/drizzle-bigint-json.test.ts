import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const preloadPath = fileURLToPath(
  new URL("../../../scripts/drizzle-bigint-json.cjs", import.meta.url),
);

describe("Drizzle Kit BigInt JSON preload", () => {
  it("serializes bigint defaults as decimal strings in the CLI child process", () => {
    const result = spawnSync(
      process.execPath,
      [
        "--require",
        preloadPath,
        "-e",
        "process.stdout.write(JSON.stringify({ value: 9007199254740993n }))",
      ],
      { encoding: "utf8" },
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe('{"value":"9007199254740993"}');
  });

  it("does not patch the test or application process", () => {
    const descriptorBefore = Object.getOwnPropertyDescriptor(
      BigInt.prototype,
      "toJSON",
    );
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        "try { JSON.stringify(1n); process.exit(1); } catch { process.exit(0); }",
      ],
      { encoding: "utf8" },
    );
    const descriptorAfter = Object.getOwnPropertyDescriptor(
      BigInt.prototype,
      "toJSON",
    );

    expect(result.status).toBe(0);
    expect(descriptorAfter).toEqual(descriptorBefore);
  });
});
