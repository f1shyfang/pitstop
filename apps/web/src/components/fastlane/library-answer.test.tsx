// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LibraryReply } from "@/modules/chat/library";
import { LibraryAnswer } from "./library-answer";

afterEach(cleanup);
describe("main chat library citations", () => {
  it("opens the source for this message and renders source text safely", () => {
    const reply: LibraryReply = {
      workspaceId: "workspace",
      workspaceName: "X post library",
      answer: {
        status: "answered",
        statements: [{ text: "A grounded answer", sourceIds: ["S1"] }],
        sources: [
          {
            sourceId: "S1",
            postId: "post",
            revisionId: "revision",
            platform: "x",
            author: "Chris Yoo",
            body: "<script>untrusted source</script>",
            truncated: false,
          },
        ],
        model: "small",
        promptVersion: "v1",
        usage: null,
      },
    };
    render(
      <>
        <LibraryAnswer reply={reply} messageId="first" />
        <LibraryAnswer reply={reply} messageId="second" />
      </>,
    );
    fireEvent.click(
      screen.getAllByRole("link", { name: "Read post source 1" })[1],
    );
    expect(
      (document.getElementById("library-second-S1") as HTMLDetailsElement).open,
    ).toBe(true);
    expect(
      (document.getElementById("library-first-S1") as HTMLDetailsElement).open,
    ).toBe(false);
    expect(document.querySelector("script")).toBeNull();
  });
});
