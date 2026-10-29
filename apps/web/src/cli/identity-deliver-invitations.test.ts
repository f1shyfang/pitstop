import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { parseRunnerLimit } from "./identity-deliver-invitations";

describe("identity invitation runner CLI arguments", () => {
  it("uses the server batch default or accepts a bounded explicit limit", () => {
    expect(parseRunnerLimit(["--once"])).toBeUndefined();
    expect(parseRunnerLimit(["--once", "--limit", "1"])).toBe(1);
    expect(parseRunnerLimit(["--once", "--limit=25"])).toBe(25);
  });

  it("rejects unknown, duplicated, malformed and oversized options", () => {
    for (const args of [
      ["--unknown"],
      [],
      ["--limit", "1"],
      ["--once", "--limit"],
      ["--once", "--limit", "0"],
      ["--once", "--limit", "26"],
      ["--once", "--limit", "2.5"],
      ["--once", "--limit", "1", "--limit=2"],
    ])
      expect(() => parseRunnerLimit(args)).toThrow();
  });

  it("boots the real server-only TypeScript entrypoint and denies missing credentials safely", () => {
    const child = spawnSync(
      process.execPath,
      [
        "--conditions=react-server",
        "--import",
        "tsx",
        "src/cli/identity-deliver-invitations.ts",
        "--once",
      ],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 15_000,
        env: {
          ...process.env,
          INTERNAL_JOB_TOKEN: "",
          INTERNAL_JOB_SCOPES: "",
          DATABASE_URL: "",
          CLERK_SECRET_KEY: "",
        },
      },
    );
    expect(child.status).toBe(1);
    expect(child.stdout).toBe("");
    expect(child.stderr).toContain("Invitation runner failed.");
    expect(child.stderr).not.toContain("ERR_MODULE_NOT_FOUND");
    expect(child.stderr).not.toContain("server-only");
  });
});
