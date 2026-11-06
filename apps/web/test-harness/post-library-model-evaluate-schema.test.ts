import { describe, expect, it } from "vitest";
import { z } from "zod";
import { postLibraryDraftSchema } from "../scripts/post-library-model-evaluate-schema";

describe("model draft strict JSON schema", () => {
  it("requires sourceIds on every post rather than relying on a local default", () => {
    const document = z.toJSONSchema(postLibraryDraftSchema) as unknown as {
      properties: {
        posts: {
          items: { required: string[]; properties: Record<string, unknown> };
        };
      };
    };
    expect(document.properties.posts.items.required).toContain("sourceIds");
    expect(document.properties.posts.items.properties).not.toHaveProperty(
      "sourceIds.default",
    );
    expect(
      postLibraryDraftSchema.safeParse({
        posts: [{ text: "A post" }, { text: "Another" }, { text: "Three" }],
      }).success,
    ).toBe(false);
    expect(
      postLibraryDraftSchema.safeParse({
        posts: [
          { text: "A post", sourceIds: [] },
          { text: "Another", sourceIds: [] },
          { text: "Three", sourceIds: [] },
        ],
      }).success,
    ).toBe(true);
  });
});
