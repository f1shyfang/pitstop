import type { UIMessage } from "ai";
import { describe, expect, it, vi } from "vitest";
import { authorizeLibraryHistory, libraryQuestion } from "./library";

describe("library chat history", () => {
  it("routes explicit library requests without a model classifier", () => {
    expect(libraryQuestion("/posts What works?")).toBe("What works?");
    expect(
      libraryQuestion("Search the post library for cloud examples"),
    ).toContain("cloud");
    expect(libraryQuestion("Summarize all 233 posts")).not.toBeNull();
    expect(libraryQuestion("Write an ad")).toBeNull();
    expect(libraryQuestion("Write an X post about small launches")).toBe(
      "Find reference X posts for: Write an X post about small launches",
    );
    expect(libraryQuestion("Draft a tweet for founders")).not.toBeNull();
  });
  it("redacts historical library answers if current membership or sources are unavailable", async () => {
    const read = vi.fn().mockRejectedValue(new Error("revoked"));
    const messages: UIMessage[] = [
      {
        id: "answer",
        role: "assistant",
        parts: [
          {
            type: "data-library",
            data: {
              workspaceId: "workspace",
              answer: {
                sources: [],
                statements: [{ text: "Revoked content" }],
              },
            },
          },
        ],
      },
    ];
    const result = await authorizeLibraryHistory("owner", messages, {
      answer: vi.fn(),
      read,
    });
    expect(read).toHaveBeenCalledWith("owner", expect.anything());
    expect(JSON.stringify(result)).not.toContain("Revoked content");
    expect(JSON.stringify(result)).toContain("no longer available");
  });
});
