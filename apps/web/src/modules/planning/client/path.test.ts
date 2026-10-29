import { describe, expect, it } from "vitest";
import { isPlanningRequestBodyTooLarge, workspaceScopedPath } from "./path";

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

describe("Planning request body limit", () => {
  it("measures serialized UTF-8 bytes and preserves the unsent draft", () => {
    expect(
      isPlanningRequestBodyTooLarge(
        JSON.stringify({ text: "a".repeat(16_000) }),
      ),
    ).toBe(false);
    expect(
      isPlanningRequestBodyTooLarge(
        JSON.stringify({ text: "é".repeat(8_200) }),
      ),
    ).toBe(true);
  });
});
