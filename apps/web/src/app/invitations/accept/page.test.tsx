// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import AcceptInvitationPage, { metadata } from "./page";

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) =>
    React.createElement("a", { href }, children),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("deferred invitation acceptance page", () => {
  it("keeps privacy metadata and never exposes the URL token", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    window.history.replaceState(
      {},
      "",
      "/invitations/accept?token=private-token",
    );

    render(<AcceptInvitationPage />);

    expect(metadata).toEqual({
      referrer: "no-referrer",
      robots: { index: false, follow: false },
    });
    expect(
      screen.getByText("Invitations are unavailable during the pilot"),
    ).not.toBeNull();
    expect(document.body.textContent).not.toContain("private-token");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      screen
        .getByRole("link", { name: "Go to workspaces" })
        .getAttribute("href"),
    ).toBe("/settings/workspaces");
  });
});
