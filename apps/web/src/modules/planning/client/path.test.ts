import { describe, expect, it } from "vitest";
import { workspaceScopedPath } from "./path";

describe("Planning workspace selector path", () => {
  it("keeps Identity's replacement token raw while encoding other query values", () => {
    const path = workspaceScopedPath(
      "/api/planning/campaigns?pageSize=25&cursor=a%2Bb&workspaceId=ignored",
    );
    expect(path).toBe(
      "/api/planning/campaigns?pageSize=25&cursor=a%2Bb&workspaceId=:workspaceId",
    );
    expect(
      path.replaceAll(":workspaceId", "10000000-0000-4000-8000-000000000001"),
    ).toContain("workspaceId=10000000-0000-4000-8000-000000000001");
  });
});
