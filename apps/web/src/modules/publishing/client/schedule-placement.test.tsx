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

function baseForm(accountId = "account-a") {
  fireEvent.change(screen.getByLabelText("Publishing account"), {
    target: { value: accountId },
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

function configureBatch(
  confirm?: (body: {
    destinations: Array<{ placementId: string }>;
  }) => Promise<unknown>,
) {
  const reviewed: Array<typeof review> = [];
  apiState.request.mockImplementation((path, init) => {
    if (path.includes("/options?"))
      return Promise.resolve({
        ...options,
        accounts: ["a", "b", "c"].map((id) => ({
          ...options.accounts[0],
          id: `account-${id}`,
          displayName: `Channel ${id}`,
          handle: `@${id}`,
        })),
      });
    if (path.endsWith("/placements/review")) {
      const body = JSON.parse(String(init?.body));
      const result = {
        ...review,
        placementId: `placement-${reviewed.length + 1}`,
        digest: `digest-${reviewed.length + 1}`,
        accountLabel: body.accountId,
        snapshot: {
          ...review.snapshot,
          accountId: body.accountId,
          mode: body.mode,
          mediaId: body.mediaId,
          caption: body.caption,
          campaignId: body.campaignId,
        },
      };
      reviewed.push(result);
      return Promise.resolve(result);
    }
    if (path.endsWith("/placements/confirm")) {
      const body = JSON.parse(String(init?.body));
      if (confirm) return confirm(body);
      return Promise.resolve({
        placements: body.destinations.map((item: { placementId: string }) => ({
          placementId: item.placementId,
          revision: review.revision,
          state: "scheduled",
          scheduledAt: review.snapshot.scheduledAt,
          jobId: `job-${item.placementId}`,
        })),
      });
    }
    return Promise.resolve({});
  });
  return reviewed;
}
async function arrangeBatch(
  props: Parameters<typeof SchedulePlacement>[0] = {
    creativeVersionId: "variant-a",
    caption: "Original caption",
  },
) {
  const view = render(<SchedulePlacement {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Schedule post" }));
  await screen.findByLabelText("Ready video");
  baseForm();
  fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Add another destination" }),
  );
  baseForm("account-b");
  fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
  await screen.findByRole("region", { name: "Review destination 2" });
  return view;
}
function consentBatch() {
  fireEvent.click(
    screen.getByLabelText(
      "I reviewed every listed destination and approve this exact batch.",
    ),
  );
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
          revision: review.revision,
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
            revision: review.revision,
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
  it("reviews two exact destinations before one explicitly consented atomic confirmation", async () => {
    const secondAccount = {
      ...options.accounts[0],
      id: "account-b",
      displayName: "Second channel",
      handle: "@second",
    };
    let reviews = 0;
    apiState.request.mockImplementation((path, init) => {
      if (path.includes("/options?"))
        return Promise.resolve({
          ...options,
          accounts: [...options.accounts, secondAccount],
        });
      if (path.endsWith("/placements/review")) {
        reviews++;
        const body = JSON.parse(String(init?.body));
        return Promise.resolve({
          ...review,
          placementId: `placement-${reviews}`,
          digest: `digest-${reviews}`,
          accountLabel: reviews === 1 ? "Channel" : "Second channel",
          snapshot: {
            ...review.snapshot,
            accountId: body.accountId,
            caption: body.caption,
          },
        });
      }
      if (path.endsWith("/placements/confirm")) {
        const body = JSON.parse(String(init?.body));
        return Promise.resolve({
          placements: body.destinations.map(
            (item: { placementId: string }) => ({
              placementId: item.placementId,
              revision: review.revision,
              state: "scheduled",
              scheduledAt: review.snapshot.scheduledAt,
              jobId: `job-${item.placementId}`,
            }),
          ),
        });
      }
      return Promise.resolve({});
    });
    await openPlacement();
    fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Add another destination" }),
    );
    fireEvent.change(screen.getByLabelText("Publishing account"), {
      target: { value: "account-b" },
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
    fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
    const approve = await screen.findByRole("button", {
      name: "Approve and schedule all destinations",
    });
    expect((approve as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(
      screen.getByLabelText(
        "I reviewed every listed destination and approve this exact batch.",
      ),
    );
    fireEvent.click(approve);
    await screen.findByText(/2 destinations scheduled/);
    const confirms = apiState.request.mock.calls.filter(([path]) =>
      path.endsWith("/placements/confirm"),
    );
    expect(confirms).toHaveLength(1);
    expect(JSON.parse(String(confirms[0]?.[1]?.body))).toEqual({
      requestKey: expect.any(String),
      consent: true,
      destinations: [
        {
          placementId: "placement-1",
          expectedRevision: 2,
          reviewDigest: "digest-1",
        },
        {
          placementId: "placement-2",
          expectedRevision: 2,
          reviewDigest: "digest-2",
        },
      ],
    });
  });
  it("retains a lost batch submit byte for byte across caption changes and close/reopen, with one complete callback", async () => {
    let attempts = 0;
    const complete = vi.fn(),
      single = vi.fn();
    configureBatch(async (body) => {
      if (++attempts === 1) throw Error("Network lost");
      return {
        placements: body.destinations.map((item) => ({
          placementId: item.placementId,
          revision: review.revision,
          state: "scheduled",
          scheduledAt: review.snapshot.scheduledAt,
          jobId: `job-${item.placementId}`,
        })),
      };
    });
    const view = await arrangeBatch({
      creativeVersionId: "variant-a",
      caption: "Original caption",
      onScheduled: single,
      onBatchScheduled: complete,
    });
    consentBatch();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Approve and schedule all destinations",
      }),
    );
    await screen.findByRole("button", {
      name: "Retry exact batch confirmation",
    });
    expect(
      (screen.getByLabelText("Publishing account") as HTMLSelectElement)
        .disabled ||
        screen.getByLabelText("Publishing account").closest("fieldset")
          ?.disabled,
    ).toBe(true);
    view.rerender(
      <SchedulePlacement
        creativeVersionId="variant-a"
        caption="Changed source caption"
        onScheduled={single}
        onBatchScheduled={complete}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "Schedule post" }));
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Retry exact batch confirmation",
      }),
    );
    await screen.findByText(/2 destinations scheduled/);
    const bodies = apiState.request.mock.calls
      .filter(([path]) => path.endsWith("/placements/confirm"))
      .map(([, init]) => init?.body);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(bodies[0]);
    expect(complete).toHaveBeenCalledOnce();
    expect(complete.mock.calls[0]?.[0].placements).toHaveLength(2);
    expect(single).not.toHaveBeenCalled();
  });
  it("requires explicit removal and never downgrades the remaining destination to a single write", async () => {
    configureBatch();
    await arrangeBatch();
    consentBatch();
    fireEvent.click(
      screen.getByRole("button", { name: "Remove destination 1" }),
    );
    expect(
      screen.getByText(/already created draft stays unscheduled/),
    ).toBeTruthy();
    expect(
      screen.getAllByRole("region", { name: /Review destination/ }),
    ).toHaveLength(2);
    fireEvent.click(
      screen.getByRole("button", { name: "Remove from this confirmation" }),
    );
    expect(
      screen.getAllByRole("region", { name: /Review destination/ }),
    ).toHaveLength(1);
    expect(
      (
        screen.getByLabelText(
          "I reviewed every listed destination and approve this exact batch.",
        ) as HTMLInputElement
      ).checked,
    ).toBe(false);
    expect(
      (
        screen.getByRole("button", {
          name: "Approve and schedule all destinations",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      screen.queryByRole("button", { name: "Approve and schedule" }),
    ).toBeNull();
    expect(
      apiState.request.mock.calls.some(([, init]) => init?.method === "DELETE"),
    ).toBe(false);
  });
  it("rejects duplicate account and mode before creating another review", async () => {
    configureBatch();
    await openPlacement();
    fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Add another destination" }),
    );
    baseForm("account-a");
    fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
    await screen.findByText(/account and mode already have/);
    expect(
      apiState.request.mock.calls.filter(([path]) =>
        path.endsWith("/placements/review"),
      ),
    ).toHaveLength(1);
  });
  it("checks every review expiry again at submission without silently omitting one", async () => {
    const reviewed = configureBatch();
    await arrangeBatch();
    consentBatch();
    const now = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse(reviewed[0].expiresAt) + 1);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Approve and schedule all destinations",
      }),
    );
    await screen.findByText(/A review expired/);
    expect(
      screen.getAllByRole("region", { name: /Review destination/ }),
    ).toHaveLength(2);
    expect(
      apiState.request.mock.calls.filter(([path]) =>
        path.endsWith("/placements/confirm"),
      ),
    ).toHaveLength(0);
    now.mockRestore();
  });
  it("keeps all reviews visible when a source caption changes and requires explicit discard", async () => {
    configureBatch();
    const view = await arrangeBatch();
    consentBatch();
    view.rerender(
      <SchedulePlacement
        creativeVersionId="variant-a"
        caption="New source caption"
      />,
    );
    await screen.findByText(/source caption changed/);
    expect(
      screen.getAllByRole("region", { name: /Review destination/ }),
    ).toHaveLength(2);
    expect(
      (
        screen.getByRole("button", {
          name: "Approve and schedule all destinations",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Discard destination reviews" }),
    );
    expect(
      screen.queryAllByRole("region", { name: /Review destination/ }),
    ).toHaveLength(0);
    expect(
      screen.getByText(/Removed review drafts remain unscheduled/),
    ).toBeTruthy();
  });
  it.each([
    "partial",
    "wrong revision",
    "wrong time",
    "duplicate job",
    "reversed",
  ] as const)(
    "refuses %s confirmation results and retries only the unchanged entire batch",
    async (fault) => {
      let attempts = 0;
      const complete = vi.fn();
      configureBatch(async (body) => {
        const placements = body.destinations.map((item) => ({
          placementId: item.placementId,
          revision: review.revision,
          state: "scheduled",
          scheduledAt: review.snapshot.scheduledAt,
          jobId: `job-${item.placementId}`,
        }));
        if (++attempts === 1) {
          if (fault === "partial") placements.pop();
          if (fault === "wrong revision") placements[1].revision += 1;
          if (fault === "wrong time")
            placements[1].scheduledAt = "2099-01-02T11:00:00Z";
          if (fault === "duplicate job")
            placements[1].jobId = placements[0].jobId;
          if (fault === "reversed") placements.reverse();
        }
        return { placements };
      });
      await arrangeBatch({
        creativeVersionId: "variant-a",
        caption: "Original caption",
        onBatchScheduled: complete,
      });
      consentBatch();
      fireEvent.click(
        screen.getByRole("button", {
          name: "Approve and schedule all destinations",
        }),
      );
      await screen.findByText(/did not match every reviewed destination/);
      expect(complete).not.toHaveBeenCalled();
      fireEvent.click(
        screen.getByRole("button", { name: "Retry exact batch confirmation" }),
      );
      await screen.findByText(/2 destinations scheduled/);
      const commands = apiState.request.mock.calls.filter(([path]) =>
        path.endsWith("/placements/confirm"),
      );
      expect(commands[1]?.[1]?.body).toBe(commands[0]?.[1]?.body);
      expect(complete).toHaveBeenCalledOnce();
    },
  );
  it.each(["actor", "workspace", "generation"])(
    "ignores a late batch acknowledgment after %s changes",
    async (change) => {
      let finish!: (value: unknown) => void;
      const complete = vi.fn();
      configureBatch(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const view = await arrangeBatch({
        creativeVersionId: "variant-a",
        caption: "Original caption",
        onBatchScheduled: complete,
      });
      consentBatch();
      const button = screen.getByRole("button", {
        name: "Approve and schedule all destinations",
      });
      act(() => {
        fireEvent.click(button);
        fireEvent.click(button);
      });
      expect(
        apiState.request.mock.calls.filter(([path]) =>
          path.endsWith("/placements/confirm"),
        ),
      ).toHaveLength(1);
      workspaceState.generation++;
      if (change === "actor") workspaceState.actorId = "actor-b";
      if (change === "workspace") workspaceState.id = "workspace-b";
      view.rerender(
        <SchedulePlacement
          creativeVersionId="variant-a"
          caption="Original caption"
          onBatchScheduled={complete}
        />,
      );
      await act(async () =>
        finish({
          placements: ["placement-1", "placement-2"].map((id) => ({
            placementId: id,
            revision: review.revision,
            state: "scheduled",
            scheduledAt: review.snapshot.scheduledAt,
            jobId: `job-${id}`,
          })),
        }),
      );
      expect(complete).not.toHaveBeenCalled();
      expect(screen.queryByText(/2 destinations scheduled/)).toBeNull();
    },
  );
  it("keeps reviewed batch fields locked until an explicit remove or add action", async () => {
    configureBatch();
    await arrangeBatch();
    consentBatch();
    fireEvent.change(screen.getByLabelText("Caption"), {
      target: { value: "Unreviewed change" },
    });
    expect(
      screen.getAllByRole("region", { name: /Review destination/ }),
    ).toHaveLength(2);
    expect(
      (screen.getByLabelText("Caption") as HTMLTextAreaElement).value,
    ).toBe("Original caption");
    expect(
      (
        screen.getByLabelText(
          "I reviewed every listed destination and approve this exact batch.",
        ) as HTMLInputElement
      ).checked,
    ).toBe(true);
  });
  it("requires fresh reviews after an authoritative all-or-none conflict but retains every intended destination", async () => {
    configureBatch(async () => {
      throw Object.assign(Error("The review expired"), {
        code: "CONFLICT",
        status: 409,
      });
    });
    await arrangeBatch();
    consentBatch();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Approve and schedule all destinations",
      }),
    );
    await screen.findByText(/batch needs fresh destination reviews/);
    expect(
      screen.getAllByRole("region", { name: /Review destination/ }),
    ).toHaveLength(2);
    expect(
      (
        screen.getByRole("button", {
          name: "Approve and schedule all destinations",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      apiState.request.mock.calls.filter(([path]) =>
        path.endsWith("/placements/confirm"),
      ),
    ).toHaveLength(1);
  });
  it("does not unlock an ambiguous batch merely because a transport message contains stale", async () => {
    configureBatch(async () => {
      throw Error("Stale transport connection");
    });
    await arrangeBatch();
    consentBatch();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Approve and schedule all destinations",
      }),
    );
    await screen.findByRole("button", {
      name: "Retry exact batch confirmation",
    });
    expect(
      (
        screen.getByRole("button", {
          name: "Discard destination reviews",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      screen.queryByText(/batch needs fresh destination reviews/),
    ).toBeNull();
  });
  it("does not submit when current session authorization changed before rerender", async () => {
    configureBatch();
    await arrangeBatch();
    consentBatch();
    apiState.isCurrent.mockReturnValue(false);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Approve and schedule all destinations",
      }),
    );
    expect(
      apiState.request.mock.calls.filter(([path]) =>
        path.endsWith("/placements/confirm"),
      ),
    ).toHaveLength(0);
  });
  it("lets the user explicitly cancel an unreviewed third destination and confirm the two completed reviews", async () => {
    configureBatch();
    await arrangeBatch();
    fireEvent.click(
      screen.getByRole("button", { name: "Add another destination" }),
    );
    baseForm("account-c");
    expect(
      (
        screen.getByRole("button", {
          name: "Approve and schedule all destinations",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Cancel adding this unreviewed destination",
      }),
    );
    expect(screen.queryByLabelText("Publishing account")).toBeNull();
    consentBatch();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Approve and schedule all destinations",
      }),
    );
    await screen.findByText(/2 destinations scheduled/);
    expect(
      apiState.request.mock.calls.filter(([path]) =>
        path.endsWith("/placements/review"),
      ),
    ).toHaveLength(2);
    const confirm = apiState.request.mock.calls.find(([path]) =>
      path.endsWith("/placements/confirm"),
    );
    expect(
      JSON.parse(String(confirm?.[1]?.body)).destinations.map(
        (item: { placementId: string }) => item.placementId,
      ),
    ).toEqual(["placement-1", "placement-2"]);
  });
  it("caps the review list at twenty and confirms all twenty in the original order", async () => {
    configureBatch();
    const implementation = apiState.request.getMockImplementation();
    if (!implementation) throw Error("Batch transport missing");
    apiState.request.mockImplementation((path, init) =>
      path.includes("/options?")
        ? Promise.resolve({
            ...options,
            accounts: Array.from({ length: 21 }, (_, index) => ({
              ...options.accounts[0],
              id: `account-${String.fromCharCode(97 + index)}`,
              displayName: `Channel ${index + 1}`,
            })),
          })
        : implementation(path, init),
    );
    await openPlacement();
    fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
    await screen.findByRole("region", { name: "Review snapshot" });
    for (let index = 1; index < 20; index++) {
      fireEvent.click(
        screen.getByRole("button", { name: "Add another destination" }),
      );
      baseForm(`account-${String.fromCharCode(97 + index)}`);
      fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
      await screen.findByRole("region", {
        name: `Review destination ${index + 1}`,
      });
    }
    expect(
      (
        screen.getByRole("button", {
          name: "Add another destination",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      apiState.request.mock.calls.filter(([path]) =>
        path.endsWith("/placements/review"),
      ),
    ).toHaveLength(20);
    consentBatch();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Approve and schedule all destinations",
      }),
    );
    await screen.findByText(/20 destinations scheduled/);
    const confirm = apiState.request.mock.calls.find(([path]) =>
      path.endsWith("/placements/confirm"),
    );
    expect(
      JSON.parse(String(confirm?.[1]?.body)).destinations.map(
        (item: { placementId: string }) => item.placementId,
      ),
    ).toEqual(
      Array.from({ length: 20 }, (_, index) => `placement-${index + 1}`),
    );
  });
});
