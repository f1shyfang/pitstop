// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TikTokPublicEvidence } from "./tiktok-public-evidence";

const page = {
  protocol: "tiktok_public_evidence_view_v1",
  operationId: "f36cb04d-fd30-45d4-9fa8-701dc986cc21",
  version: "7",
  publicIds: ["9007199254740993", "9007199254740995"],
  cardinalityAttention: true,
  reservationState: "held",
  hasMore: false,
};
afterEach(cleanup);
describe("unmounted TikTok durable public evidence display", () => {
  it("shows every supplied lossless ID and the original held accounting without offering content retry", () => {
    render(<TikTokPublicEvidence page={page} />);
    for (const id of page.publicIds) expect(screen.getByText(id)).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain(
      "multiple public videos",
    );
    expect(
      screen.getByText("The original pilot post unit remains held."),
    ).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("keeps pagination explicit without claiming a partial page is all known evidence", () => {
    const next = vi.fn();
    render(
      <TikTokPublicEvidence
        page={{ ...page, publicIds: [page.publicIds[0]], hasMore: true }}
        onLoadMore={next}
      />,
    );
    expect(
      screen.getByText("More known public video IDs remain to be shown."),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Load more known video IDs" }),
    );
    expect(next).toHaveBeenCalledTimes(1);
  });
  it("does not round numeric IDs or invent the attention state of an invalid server projection", () => {
    const { rerender } = render(
      <TikTokPublicEvidence
        page={{ ...page, publicIds: [9007199254740992] }}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "evidence is unavailable",
    );
    expect(screen.queryByText("9007199254740992")).toBeNull();
    rerender(
      <TikTokPublicEvidence page={{ ...page, cardinalityAttention: false }} />,
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "evidence is unavailable",
    );
  });
  it("renders replacement facts directly and does not retain the prior operation's private IDs", () => {
    const { rerender } = render(<TikTokPublicEvidence page={page} />);
    rerender(
      <TikTokPublicEvidence
        page={{
          ...page,
          publicIds: [],
          cardinalityAttention: false,
          reservationState: "released",
        }}
      />,
    );
    for (const id of page.publicIds) expect(screen.queryByText(id)).toBeNull();
    expect(
      screen.getByText("No verified public video ID is currently available."),
    ).toBeTruthy();
    expect(
      screen.getByText("The original pilot post unit is released."),
    ).toBeTruthy();
  });
});
