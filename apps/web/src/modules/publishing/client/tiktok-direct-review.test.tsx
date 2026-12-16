// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TikTokDirectReview } from "./tiktok-direct-review";

const { api, workspace } = vi.hoisted(() => ({
  api: { request: vi.fn(), isCurrent: () => true },
  workspace: {
    status: "ready",
    actorId: "actor-a",
    id: "workspace-a",
    generation: 1,
  },
}));
vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspaceApi: () => api,
  useWorkspace: () => workspace,
}));
const accountId = "a7604ac0-42bb-4ac0-bd18-ff44f8fcf6ba";
function response() {
  return {
    receiptId: "ee8398f9-e40d-4dc6-a38c-93cab523b6a3",
    accountId,
    accountRevision: "1",
    digest: "a".repeat(64),
    observedAt: new Date().toISOString().replace("Z", "000Z"),
    expiresAt: new Date(Date.now() + 300000).toISOString().replace("Z", "000Z"),
    creator: {
      username: "actual_creator",
      nickname: "Actual creator",
      privacyLevelOptions: ["PUBLIC_TO_EVERYONE"],
      commentDisabled: false,
      duetDisabled: true,
      stitchDisabled: false,
      maxVideoPostDurationSec: 60,
    },
  };
}
describe("TikTok current creator and explicit per-post consent", () => {
  beforeEach(() => {
    api.request.mockReset();
    api.request.mockResolvedValue(response());
    workspace.id = "workspace-a";
    workspace.generation = 1;
  });
  afterEach(cleanup);
  it("does not preselect audience/interactions/terms and emits only exact chosen consent", async () => {
    const onChange = vi.fn();
    render(
      <TikTokDirectReview
        accountId={accountId}
        accountRevision="1"
        durationMs={12000}
        mediaKey="media-v1"
        onChange={onChange}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Read latest TikTok creator details",
      }),
    );
    await screen.findByText(/Post to Actual creator/);
    expect(
      (screen.getByLabelText("TikTok privacy") as HTMLSelectElement).value,
    ).toBe("");
    expect(
      screen
        .getAllByRole("checkbox")
        .every((box) => !(box as HTMLInputElement).checked),
    ).toBe(true);
    expect(
      (screen.getByLabelText(/Allow Duet/) as HTMLInputElement).disabled,
    ).toBe(true);
    fireEvent.change(screen.getByLabelText("TikTok privacy"), {
      target: { value: "PUBLIC_TO_EVERYONE" },
    });
    expect(onChange.mock.lastCall?.[0]).toBeUndefined();
    fireEvent.click(screen.getByLabelText(/By posting, I agree/));
    expect(onChange.mock.lastCall?.[0]).toMatchObject({
      creatorReceiptId: response().receiptId,
      creatorReceiptDigest: "a".repeat(64),
      privacyLevel: "PUBLIC_TO_EVERYONE",
      allowComment: false,
      allowDuet: false,
      allowStitch: false,
      musicUsageConfirmed: true,
      commercialContent: false,
    });
    fireEvent.click(screen.getByLabelText("Disclose commercial content"));
    expect(onChange.mock.lastCall?.[0]).toBeUndefined();
    fireEvent.click(
      screen.getByLabelText("Branded content · Paid partnership"),
    );
    expect(onChange.mock.lastCall?.[0]).toBeUndefined();
    fireEvent.click(
      screen.getByLabelText(/I agree to TikTok's Branded Content Policy/),
    );
    expect(onChange.mock.lastCall?.[0]).toMatchObject({
      brandContent: true,
      brandedContentTermsConfirmed: true,
    });
    expect(onChange.mock.lastCall?.[1]).toEqual(["brand_content"]);
  });
  it("discards late creator data after workspace generation changes", async () => {
    let resolve!: (value: unknown) => void;
    api.request.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const onChange = vi.fn(),
      view = render(
        <TikTokDirectReview
          accountId={accountId}
          accountRevision="1"
          durationMs={12000}
          mediaKey="media-v1"
          onChange={onChange}
        />,
      );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Read latest TikTok creator details",
      }),
    );
    await waitFor(() => expect(api.request).toHaveBeenCalledTimes(1));
    workspace.generation++;
    view.rerender(
      <TikTokDirectReview
        accountId={accountId}
        accountRevision="1"
        durationMs={12000}
        mediaKey="media-v1"
        onChange={onChange}
      />,
    );
    await act(async () => resolve(response()));
    expect(screen.queryByText(/Post to Actual creator/)).toBeNull();
    expect(onChange.mock.lastCall?.[0]).toBeUndefined();
  });
  it("requires fresh creator choices after media changes and blocks unavailable public privacy", async () => {
    const onChange = vi.fn(),
      view = render(
        <TikTokDirectReview
          accountId={accountId}
          accountRevision="1"
          durationMs={12000}
          mediaKey="media-v1"
          onChange={onChange}
        />,
      );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Read latest TikTok creator details",
      }),
    );
    await screen.findByText(/Post to Actual creator/);
    view.rerender(
      <TikTokDirectReview
        accountId={accountId}
        accountRevision="1"
        durationMs={12000}
        mediaKey="media-v2"
        onChange={onChange}
      />,
    );
    expect(screen.queryByText(/Post to Actual creator/)).toBeNull();
    api.request.mockResolvedValue({
      ...response(),
      creator: { ...response().creator, privacyLevelOptions: ["SELF_ONLY"] },
    });
    fireEvent.click(
      screen.getByRole("button", {
        name: "Read latest TikTok creator details",
      }),
    );
    await screen.findByText(/currently cannot post publicly/);
    expect(screen.getByLabelText("TikTok privacy").matches(":disabled")).toBe(
      true,
    );
    expect(onChange.mock.lastCall?.[0]).toBeUndefined();
  });
});
