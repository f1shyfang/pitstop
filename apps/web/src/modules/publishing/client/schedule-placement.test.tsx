// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SchedulePlacement } from "./schedule-placement";

const { apiState, workspaceState } = vi.hoisted(() => ({
  apiState: {
    request: vi.fn<(path: string, init?: RequestInit) => Promise<unknown>>(),
    isCurrent: vi.fn(() => true),
  },
  workspaceState: {
    status: "ready" as "ready" | "loading" | "unavailable",
    id: "workspace-a",
    actorId: "actor-a",
    generation: 1,
  },
}));

vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspaceApi: () => apiState,
  useWorkspace: () => workspaceState,
}));

const options = {
  workspaceId: "workspace-a",
  creativeVersionId: "variant-a",
  accounts: [
    {
      id: "account-a",
      provider: "youtube",
      displayName: "Channel",
      handle: "@channel",
      status: "connected",
      grantedScopes: [],
      capabilities: [
        { mode: "youtube_shorts", available: true, reason: "ready" },
      ],
    },
  ],
  campaigns: [
    {
      id: "campaign-a",
      version: 1,
      briefId: "brief-a",
      label: "Approved campaign",
    },
  ],
  media: [
    {
      id: "media-a",
      assetVersion: "asset-v2",
      mime: "video/mp4",
      byteSize: 1234,
      durationMs: 12000,
    },
  ],
  mandatoryDisclosures: ["Paid partnership"],
};
const review = {
  placementId: "placement-a",
  revision: 2,
  digest: "digest-a",
  expiresAt: "2099-01-01T00:00:00.000Z",
  accountLabel: "Channel",
  snapshot: {
    creativeVersionId: "variant-a",
    mediaId: "media-a",
    mediaSha256: "hash",
    mediaBytes: 1234,
    mediaContentType: "video/mp4",
    accountId: "account-a",
    mode: "youtube_shorts",
    caption: "Original caption",
    audience: "public",
    disclosures: ["Paid partnership"],
    disclosurePolicyRevision: 1,
    sourceRevision: 1,
    providerOptions: { madeForKids: false, notifySubscribers: true },
    scheduledAt: "2099-01-02T10:00:00Z",
    timeZone: "UTC",
    chosenOffset: "+00:00",
    campaignId: "campaign-a",
  },
};

function baseForm() {
  fireEvent.change(screen.getByLabelText("Publishing account"), {
    target: { value: "account-a" },
  });
  fireEvent.change(screen.getByLabelText("Publishing mode"), {
    target: { value: "youtube_shorts" },
  });
  fireEvent.change(screen.getByLabelText("Made for kids"), {
    target: { value: "no" },
  });
  fireEvent.change(screen.getByLabelText("Local date and time"), {
    target: { value: "2099-01-02T10:00" },
  });
  fireEvent.click(
    screen.getByLabelText("I understand this post will be public."),
  );
  fireEvent.click(screen.getByLabelText("Paid partnership"));
}

async function openPlacement(
  props = { creativeVersionId: "variant-a", caption: "Original caption" },
) {
  render(<SchedulePlacement {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Schedule post" }));
  await screen.findByLabelText("Ready video");
  baseForm();
}

describe("SchedulePlacement", () => {
  beforeEach(() => {
    apiState.request.mockReset();
    apiState.isCurrent.mockReturnValue(true);
    workspaceState.status = "ready";
    workspaceState.id = "workspace-a";
    workspaceState.actorId = "actor-a";
    workspaceState.generation = 1;
    apiState.request.mockImplementation((path) => {
      if (path.includes("/options?")) return Promise.resolve(options);
      if (path.endsWith("/placements/review")) return Promise.resolve(review);
      if (path.endsWith("/placements/confirm"))
        return Promise.resolve({
          placementId: "placement-a",
          revision: 3,
          state: "scheduled",
          scheduledAt: "2099-01-02T10:00:00Z",
          jobId: "job-a",
        });
      throw new Error(`Unexpected request ${path}`);
    });
  });
  afterEach(cleanup);

  it("keeps TikTok Inbox visibly disabled with its accounting-rule reason", async () => {
    apiState.request.mockResolvedValue({
      ...options,
      accounts: [
        {
          ...options.accounts[0],
          provider: "tiktok",
          capabilities: [
            { mode: "tiktok_direct", available: true, reason: "ready" },
            { mode: "tiktok_inbox", available: true, reason: "ready" },
          ],
        },
      ],
    });
    render(
      <SchedulePlacement
        creativeVersionId="variant-a"
        caption="Approved caption"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Schedule post" }));
    await screen.findByLabelText("Ready video");
    fireEvent.change(screen.getByLabelText("Publishing account"), {
      target: { value: options.accounts[0]?.id },
    });
    expect(
      (screen.getByLabelText("Publishing mode") as HTMLSelectElement).value,
    ).toBe("");
    const option = screen.getByRole("option", {
      name: "TikTok · Inbox — accounting rule pending",
    }) as HTMLOptionElement;
    expect(option.disabled).toBe(true);
  });
  it("requires a fresh explicit acknowledgement of actual server risk and binds it only to review", async () => {
    const digest = "a".repeat(64),
      changedDigest = "b".repeat(64);
    let attempts = 0;
    apiState.request.mockImplementation((path) => {
      if (path.includes("/options?")) return Promise.resolve(options);
      if (path.endsWith("/placements/review"))
        return ++attempts === 1
          ? Promise.reject(
              Object.assign(new Error("An earlier delivery is open"), {
                fields: {
                  duplicateRisk: "required",
                  duplicateRiskCount: "1",
                  duplicateRiskDigest: digest,
                },
              }),
            )
          : Promise.resolve({
              ...review,
              duplicateRiskWarning: {
                digest,
                count: 1,
                priorPlacementIds: ["earlier-placement"],
              },
            });
      return Promise.reject(
        Object.assign(new Error("Earlier delivery state changed"), {
          fields: {
            duplicateRisk: "required",
            duplicateRiskCount: "2",
            duplicateRiskDigest: changedDigest,
          },
        }),
      );
    });
    await openPlacement();
    fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
    await screen.findByRole("region", { name: "Duplicate delivery risk" });
    const label =
      "I understand the duplicate risk and want a separate placement.";
    expect((screen.getByLabelText(label) as HTMLInputElement).checked).toBe(
      false,
    );
    expect(
      (
        screen.getByRole("button", {
          name: "Review schedule",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByLabelText(label));
    fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
    await screen.findByRole("region", { name: "Review snapshot" });
    const reviews = apiState.request.mock.calls
      .filter(([path]) => path.endsWith("/placements/review"))
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(reviews[0].duplicateRiskAcknowledgement).toBeUndefined();
    expect(reviews[1].duplicateRiskAcknowledgement).toEqual({
      warningDigest: digest,
      acknowledged: true,
    });
    expect(reviews[0].requestKey).not.toBe(reviews[1].requestKey);
    fireEvent.click(
      screen.getByRole("button", { name: "Approve and schedule" }),
    );
    await screen.findByRole("region", { name: "Duplicate delivery risk" });
    expect((screen.getByLabelText(label) as HTMLInputElement).checked).toBe(
      false,
    );
    expect(
      screen.getByRole("region", { name: "Duplicate delivery risk" })
        .textContent,
    ).toContain("2 earlier deliveries");
    expect(
      screen.queryByRole("region", { name: "Review snapshot" }),
    ).toBeNull();
    const confirms = apiState.request.mock.calls
      .filter(([path]) => path.endsWith("/placements/confirm"))
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(confirms[0].duplicateRiskAcknowledgement).toBeUndefined();
  });
  it("clears duplicate-risk consent when the account or workspace generation changes", async () => {
    apiState.request.mockImplementation((path) =>
      path.includes("/options?")
        ? Promise.resolve(options)
        : Promise.reject(
            Object.assign(new Error("Open delivery"), {
              fields: {
                duplicateRisk: "required",
                duplicateRiskCount: "1",
                duplicateRiskDigest: "a".repeat(64),
              },
            }),
          ),
    );
    const view = render(
      <SchedulePlacement
        creativeVersionId="variant-a"
        caption="Original caption"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Schedule post" }));
    await screen.findByLabelText("Ready video");
    baseForm();
    fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
    await screen.findByRole("region", { name: "Duplicate delivery risk" });
    fireEvent.click(
      screen.getByLabelText(
        "I understand the duplicate risk and want a separate placement.",
      ),
    );
    fireEvent.change(screen.getByLabelText("Publishing account"), {
      target: { value: "" },
    });
    expect(
      screen.queryByRole("region", { name: "Duplicate delivery risk" }),
    ).toBeNull();
    workspaceState.generation++;
    view.rerender(
      <SchedulePlacement
        creativeVersionId="variant-a"
        caption="Original caption"
      />,
    );
    await screen.findByLabelText("Ready video");
    expect(
      screen.queryByRole("region", { name: "Duplicate delivery risk" }),
    ).toBeNull();
  });
  it("invalidates the loaded review when a field changes", async () => {
    await openPlacement();
    fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
    await screen.findByRole("region", { name: "Review snapshot" });
    expect(
      within(screen.getByRole("region", { name: "Review snapshot" })).getByText(
        "Approved campaign",
      ),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Caption"), {
      target: { value: "Edited caption" },
    });
    expect(
      screen.queryByRole("region", { name: "Review snapshot" }),
    ).toBeNull();
    expect(
      (
        screen.getByRole("button", {
          name: "Review schedule",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(
      apiState.request.mock.calls.filter(([path]) =>
        String(path).endsWith("/placements/confirm"),
      ),
    ).toHaveLength(0);
  });

  it("leaves an unscheduled placement after server rejection", async () => {
    apiState.request.mockImplementation((path) =>
      path.includes("/options?")
        ? Promise.resolve(options)
        : path.endsWith("/placements/review")
          ? Promise.resolve(review)
          : Promise.reject(new Error("Approval was rejected")),
    );
    await openPlacement();
    fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
    await screen.findByRole("region", { name: "Review snapshot" });
    fireEvent.click(
      screen.getByRole("button", { name: "Approve and schedule" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Approval was rejected",
    );
    expect(screen.queryByText(/Scheduled for/)).toBeNull();
    expect(screen.queryByRole("link", { name: "Open Calendar" })).toBeNull();
  });

  it("ignores a deferred review after the workspace or selected variant changes", async () => {
    let resolveReview!: (value: unknown) => void;
    apiState.request.mockImplementation((path) =>
      path.includes("/options?")
        ? Promise.resolve(options)
        : new Promise((resolve) => {
            resolveReview = resolve;
          }),
    );
    const view = render(
      <SchedulePlacement
        creativeVersionId="variant-a"
        caption="Original caption"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Schedule post" }));
    await screen.findByLabelText("Ready video");
    baseForm();
    fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
    view.rerender(
      <SchedulePlacement
        creativeVersionId="variant-b"
        caption="Other caption"
      />,
    );
    await waitFor(() =>
      expect(
        apiState.request.mock.calls.some(([path]) =>
          String(path).includes("creativeVersionId=variant-b"),
        ),
      ).toBe(true),
    );
    await act(async () => resolveReview(review));
    expect(
      screen.queryByRole("region", { name: "Review snapshot" }),
    ).toBeNull();
  });

  it("ignores a deferred review after the workspace generation changes", async () => {
    let resolveReview!: (value: unknown) => void;
    apiState.request.mockImplementation((path) =>
      path.includes("/options?")
        ? Promise.resolve(options)
        : new Promise((resolve) => {
            resolveReview = resolve;
          }),
    );
    const view = render(
      <SchedulePlacement
        creativeVersionId="variant-a"
        caption="Original caption"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Schedule post" }));
    await screen.findByLabelText("Ready video");
    baseForm();
    fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
    workspaceState.id = "workspace-b";
    workspaceState.generation += 1;
    view.rerender(
      <SchedulePlacement
        creativeVersionId="variant-a"
        caption="Original caption"
      />,
    );
    await waitFor(() =>
      expect(
        apiState.request.mock.calls.filter(([path]) =>
          String(path).includes("/options?creativeVersionId=variant-a"),
        ).length,
      ).toBe(2),
    );
    await act(async () => resolveReview(review));
    expect(
      screen.queryByRole("region", { name: "Review snapshot" }),
    ).toBeNull();
  });

  it("reuses the review request key when the same payload is retried", async () => {
    let attempts = 0;
    apiState.request.mockImplementation((path) => {
      if (path.includes("/options?")) return Promise.resolve(options);
      if (path.endsWith("/placements/review"))
        return ++attempts === 1
          ? Promise.reject(new Error("Network lost"))
          : Promise.resolve(review);
      return Promise.resolve({});
    });
    await openPlacement();
    fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
    await screen.findByRole("region", { name: "Review snapshot" });
    const reviewBodies = apiState.request.mock.calls
      .filter(
        ([path, init]) =>
          String(path).endsWith("/placements/review") &&
          init?.method === "POST",
      )
      .map(
        ([, init]) => JSON.parse(String(init?.body)) as { requestKey: string },
      );
    expect(reviewBodies).toHaveLength(2);
    expect(reviewBodies[0]?.requestKey).toBe(reviewBodies[1]?.requestKey);
  });

  it.each(["Review expired", "The reviewed account is stale"])(
    "rotates review keys after %s",
    async (reason) => {
      apiState.request.mockImplementation((path) => {
        if (path.includes("/options?")) return Promise.resolve(options);
        if (path.endsWith("/placements/review")) return Promise.resolve(review);
        return Promise.reject(new Error(reason));
      });
      await openPlacement();
      fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
      await screen.findByRole("region", { name: "Review snapshot" });
      fireEvent.click(
        screen.getByRole("button", { name: "Approve and schedule" }),
      );
      await screen.findByRole("alert");
      expect(
        screen.queryByRole("region", { name: "Review snapshot" }),
      ).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
      await screen.findByRole("region", { name: "Review snapshot" });
      const bodies = apiState.request.mock.calls
        .filter(([path]) => path.endsWith("/placements/review"))
        .map(([, init]) => JSON.parse(String(init?.body)));
      expect(bodies).toHaveLength(2);
      expect(bodies[0].requestKey).not.toBe(bodies[1].requestKey);
    },
  );

  it("lets an expired review be replaced without changing its intended fields", async () => {
    let attempts = 0;
    apiState.request.mockImplementation((path) =>
      path.includes("/options?")
        ? Promise.resolve(options)
        : Promise.resolve(
            ++attempts === 1
              ? { ...review, expiresAt: "2000-01-01T00:00:00Z" }
              : review,
          ),
    );
    await openPlacement();
    fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
    await screen.findByRole("region", { name: "Review snapshot" });
    expect(
      (
        screen.getByRole("button", {
          name: "Approve and schedule",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Request fresh review" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
    await screen.findByRole("region", { name: "Review snapshot" });
    const bodies = apiState.request.mock.calls
      .filter(([path]) => path.endsWith("/placements/review"))
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies).toHaveLength(2);
    expect(bodies[0].requestKey).not.toBe(bodies[1].requestKey);
    expect({ ...bodies[0], requestKey: undefined }).toEqual({
      ...bodies[1],
      requestKey: undefined,
    });
    expect(
      (
        screen.getByRole("button", {
          name: "Approve and schedule",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("keeps the confirmation key for a network retry", async () => {
    let attempts = 0;
    apiState.request.mockImplementation((path) => {
      if (path.includes("/options?")) return Promise.resolve(options);
      if (path.endsWith("/placements/review")) return Promise.resolve(review);
      return ++attempts === 1
        ? Promise.reject(new Error("Network lost"))
        : Promise.resolve({
            placementId: "placement-a",
            revision: 3,
            state: "scheduled",
            scheduledAt: "2099-01-02T10:00:00Z",
            jobId: "job-a",
          });
    });
    await openPlacement();
    fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
    await screen.findByRole("region", { name: "Review snapshot" });
    fireEvent.click(
      screen.getByRole("button", { name: "Approve and schedule" }),
    );
    await screen.findByRole("alert");
    fireEvent.click(
      screen.getByRole("button", { name: "Approve and schedule" }),
    );
    await screen.findByRole("link", { name: "Open Calendar" });
    expect(
      screen.queryByRole("button", { name: "Approve and schedule" }),
    ).toBeNull();
    const bodies = apiState.request.mock.calls
      .filter(([path]) => path.endsWith("/placements/confirm"))
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies).toHaveLength(2);
    expect(bodies[0].requestKey).toBe(bodies[1].requestKey);
  });
});
