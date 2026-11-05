// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import AcceptInvitationPage, { metadata } from "./page";

vi.mock("@/modules/identity/client/settings", () => ({
  InvitationAcceptance: () => React.createElement("main", null, "Join a workspace"),
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) =>
    React.createElement("a", { href }, children),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("invitation acceptance page", () => {
  it("keeps privacy metadata, mounts the real acceptance UI and never exposes the URL token", () => {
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
      screen.getByText("Join a workspace"),
    ).not.toBeNull();
    expect(
      screen.queryByText("Invitations are unavailable during the pilot"),
    ).toBeNull();
    expect(document.body.textContent).not.toContain("private-token");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
