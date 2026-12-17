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
import { PlacementEditor } from "./placement-editor";
import { PublicationDelivery } from "./publication-delivery";

const state = vi.hoisted(() => ({
  sessionId: "session-a",
  workspace: {
    status: "ready",
    actorId: "actor-a",
    id: "78e172d1-d40a-462e-a817-f328960d2bc2",
    generation: 1,
  },
  api: { request: vi.fn(), isCurrent: () => true },
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    sessionId: state.sessionId,
  }),
}));
vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspace: () => state.workspace,
  useWorkspaceApi: () => state.api,
}));
const placementId = "d8556d7a-cf0c-466a-a0f3-a1095d5db68b",
  accountId = "a4dc97ad-7328-4e75-8d9c-7704da134383",
  mediaId = "9215c626-c42e-4741-b687-f8c289a45d83";
function context() {
  return {
    workspaceId: state.workspace.id,
    placementId,
    revision: 1,
    state: "scheduled",
    caption: "Private original caption",
    mode: "tiktok_direct",
    audience: "public",
    disclosures: ["synthetic_media"],
    scheduledAt: new Date(Date.now() + 3600000).toISOString(),
    timeZone: "UTC",
    chosenOffset: "+00:00",
    account: { id: accountId, label: "Original creator", revision: "1" },
    media: {
      id: mediaId,
      assetVersion: "1",
      durationMs: 12000,
      previewPath: `/api/workspaces/${state.workspace.id}/creative/media/${mediaId}/preview?version=1`,
    },
    canCancel: true,
    canReschedule: true,
    reason: null,
    tiktokChoices: {
      allowComment: false,
      allowDuet: false,
      allowStitch: false,
      commercialContent: false,
      brandOrganic: false,
      brandContent: false,
    },
  };
}
function creator() {
  return {
    receiptId: "6e50e42d-d48a-42b9-bcbd-0a557a231be2",
    accountId,
    accountRevision: "1",
    digest: "b".repeat(64),
    observedAt: new Date().toISOString().replace("Z", "000Z"),
    expiresAt: new Date(Date.now() + 300000).toISOString().replace("Z", "000Z"),
    creator: {
      username: "real_creator",
      nickname: "Original creator",
      privacyLevelOptions: ["PUBLIC_TO_EVERYONE"],
      commentDisabled: false,
      duetDisabled: false,
      stitchDisabled: false,
      maxVideoPostDurationSec: 60,
    },
  };
}
beforeEach(() => {
  state.api.request.mockReset();
  state.sessionId = "session-a";
  state.workspace.status = "ready";
  state.workspace.actorId = "actor-a";
  state.workspace.id = "78e172d1-d40a-462e-a817-f328960d2bc2";
  state.workspace.generation = 1;
});
afterEach(cleanup);
describe("saved placement controller and mounted delivery presentation", () => {
  it("loads saved context, obtains explicit current creator consent, then submits actual review and confirm command shapes", async () => {
    const changed = vi.fn(),
      saved = context(),
      reviewedAt =
        new Date(Date.now() + 7200000).toISOString().slice(0, 16) + ":00.000Z";
    state.api.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/editor")) return saved;
      if (path.endsWith("/tiktok-creator-review")) return creator();
      if (path.endsWith("/reschedule/review"))
        return {
          placementId,
          revision: 2,
          state: "draft",
          digest: "c".repeat(64),
          expiresAt: new Date(Date.now() + 900000).toISOString(),
          accountLabel: "Original creator",
          snapshot: {
            ...saved,
            scheduledAt: reviewedAt,
          },
        };
      if (path.endsWith("/confirm"))
        return {
          placementId,
          revision: 2,
          state: "scheduled",
          scheduledAt: reviewedAt,
          jobId: "d7abc106-2a79-410d-bc25-d9756aa7224c",
        };
      throw new Error("unexpected_controller_call");
    });
    render(<PlacementEditor placementId={placementId} onChanged={changed} />);
    fireEvent.click(screen.getByRole("button", { name: "Manage schedule" }));
    await screen.findByText("Private original caption");
    expect(
      screen.getByLabelText("Approved saved video").getAttribute("src"),
    ).toBe(saved.media.previewPath);
    expect(
      (
        screen.getByRole("button", {
          name: "Review new publishing time",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Read latest TikTok creator details",
      }),
    );
    await screen.findByLabelText("TikTok privacy");
    expect(
      (screen.getByLabelText("TikTok privacy") as HTMLSelectElement).value,
    ).toBe("");
    fireEvent.change(screen.getByLabelText("TikTok privacy"), {
      target: { value: "PUBLIC_TO_EVERYONE" },
    });
    fireEvent.click(screen.getByLabelText(/By posting, I agree/));
    fireEvent.change(screen.getByLabelText("New local publishing time"), {
      target: {
        value: new Date(Date.now() + 7200000).toISOString().slice(0, 16),
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Review new publishing time" }),
    );
    await screen.findByRole("button", { name: "Confirm new publishing time" });
    const reviewCall = state.api.request.mock.calls.find(([path]) =>
      String(path).endsWith("/reschedule/review"),
    );
    if (!reviewCall) throw new Error("actual_review_request_missing");
    const body = JSON.parse(reviewCall[1].body);
    expect(body).toMatchObject({
      placementId,
      expectedRevision: 1,
      timeZone: "UTC",
      chosenOffset: "+00:00",
      tiktokDirectConsent: {
        creatorReceiptId: creator().receiptId,
        creatorReceiptDigest: "b".repeat(64),
        musicUsageConfirmed: true,
      },
    });
    expect(body.requestKey).toMatch(/^[a-f0-9-]{36}$/u);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm new publishing time" }),
    );
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
    const confirm = state.api.request.mock.calls.find(([path]) =>
      String(path).endsWith("/confirm"),
    );
    if (!confirm) throw new Error("actual_confirm_request_missing");
    expect(JSON.parse(confirm[1].body)).toMatchObject({
      placementId,
      expectedRevision: 2,
      reviewDigest: "c".repeat(64),
    });
  });
  it("keeps cancellation available when edit dependencies are unavailable and reuses the exact command key after transport failure", async () => {
    let attempts = 0;
    state.api.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/editor"))
        return {
          ...context(),
          canReschedule: false,
          reason: "Media is unavailable.",
        };
      if (path.endsWith("/cancel")) {
        if (++attempts === 1) throw new Error("response_lost");
        return { placementId, revision: 1, state: "cancelled" };
      }
      throw new Error("unexpected");
    });
    render(<PlacementEditor placementId={placementId} />);
    fireEvent.click(screen.getByRole("button", { name: "Manage schedule" }));
    await screen.findByText("Media is unavailable.");
    expect(
      screen.queryByRole("button", { name: "Review new publishing time" }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel saved placement" }),
    );
    await screen.findByText("response_lost");
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel saved placement" }),
    );
    await waitFor(() => expect(attempts).toBe(2));
    const calls = state.api.request.mock.calls.filter(([p]) =>
      String(p).endsWith("/cancel"),
    );
    expect(calls[0][1].body).toBe(calls[1][1].body);
    expect(JSON.parse(calls[0][1].body)).toMatchObject({
      expectedRevision: 1,
      expectedState: "scheduled",
      placementId,
    });
  });
  it("hides old private placement/media synchronously and ignores a late reload across workspace generations", async () => {
    let resolve!: (v: unknown) => void;
    state.api.request.mockResolvedValueOnce(context()).mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const view = render(<PlacementEditor placementId={placementId} />);
    fireEvent.click(screen.getByRole("button", { name: "Manage schedule" }));
    await screen.findByText("Private original caption");
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved placement" }),
    );
    state.workspace.id = "54b97d58-8e31-4cf4-bd2a-7337062dde4c";
    state.workspace.generation++;
    view.rerender(<PlacementEditor placementId={placementId} />);
    expect(screen.queryByText("Private original caption")).toBeNull();
    expect(screen.queryByLabelText("Approved saved video")).toBeNull();
    await act(async () =>
      resolve({ ...context(), caption: "Late private reply" }),
    );
    expect(screen.queryByText("Late private reply")).toBeNull();
  });
  it("renders all returned public-ID pages and clears a pending page after workspace change without a TikTok upload-resume action", async () => {
    const page = {
      protocol: "tiktok_public_evidence_view_v1",
      operationId: "98329a20-bbee-4010-b409-bd8454e66dbe",
      version: "9",
      publicIds: ["9007199254740993"],
      cardinalityAttention: true,
      reservationState: "held",
      hasMore: true,
    };
    let resolve!: (v: unknown) => void;
    state.api.request.mockImplementation(async (path: string) => {
      if (path.includes("/delivery/evidence?"))
        return {
          page: { ...page, publicIds: ["9007199254740995"], hasMore: false },
          nextCursor: null,
        };
      return {
        operationId: page.operationId,
        version: "9",
        state: "outcome_unknown",
        externalId: null,
        reason: "public_cardinality_unavailable",
        canRecheck: true,
        canResume: false,
        accountingPending: false,
        publicEvidence: { page, nextCursor: "opaque-position" },
      };
    });
    const view = render(<PublicationDelivery placementId={placementId} />);
    await screen.findByText("9007199254740993");
    fireEvent.click(
      screen.getByRole("button", { name: "Load more known video IDs" }),
    );
    await screen.findByText("9007199254740995");
    expect(screen.getByText("9007199254740993")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Continue approved upload" }),
    ).toBeNull();
    const delayed = new Promise((done) => {
      resolve = done;
    });
    state.api.request
      .mockImplementationOnce(() => delayed)
      .mockResolvedValueOnce({
        operationId: "43fba1aa-a8b7-477e-9b95-5157f356faca",
        version: "1",
        state: "scheduled",
        externalId: null,
        reason: null,
        canRecheck: false,
        canResume: false,
        accountingPending: false,
        publicEvidence: null,
      });
    fireEvent.click(screen.getByRole("button", { name: "Refresh delivery" }));
    state.workspace.id = "54b97d58-8e31-4cf4-bd2a-7337062dde4c";
    state.workspace.generation++;
    view.rerender(<PublicationDelivery placementId={placementId} />);
    expect(screen.queryByText("9007199254740993")).toBeNull();
    await screen.findByText("Delivery: scheduled.");
    await act(async () =>
      resolve({
        operationId: page.operationId,
        version: "9",
        state: "outcome_unknown",
        externalId: null,
        reason: null,
        canRecheck: true,
        canResume: false,
        accountingPending: false,
        publicEvidence: { page, nextCursor: null },
      }),
    );
    expect(screen.queryByText("9007199254740995")).toBeNull();
    expect(screen.queryByText("9007199254740993")).toBeNull();
    expect(screen.getByText("Delivery: scheduled.")).toBeTruthy();
  });
  it("discards a delayed review acknowledgement after the reviewed time changes", async () => {
    let resolve!: (value: unknown) => void;
    const saved = { ...context(), mode: "youtube_shorts", tiktokChoices: null };
    state.api.request.mockImplementation((path: string) =>
      path.endsWith("/editor")
        ? Promise.resolve(saved)
        : new Promise((done) => {
            resolve = done;
          }),
    );
    render(<PlacementEditor placementId={placementId} />);
    fireEvent.click(screen.getByRole("button", { name: "Manage schedule" }));
    await screen.findByText("Private original caption");
    fireEvent.change(screen.getByLabelText("New local publishing time"), {
      target: {
        value: new Date(Date.now() + 7200000).toISOString().slice(0, 16),
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Review new publishing time" }),
    );
    fireEvent.change(screen.getByLabelText("New local publishing time"), {
      target: {
        value: new Date(Date.now() + 10800000).toISOString().slice(0, 16),
      },
    });
    await act(async () =>
      resolve({
        placementId,
        revision: 2,
        state: "draft",
        digest: "c".repeat(64),
        expiresAt: new Date(Date.now() + 900000).toISOString(),
        accountLabel: "Original creator",
        snapshot: saved,
      }),
    );
    expect(
      screen.queryByRole("button", { name: "Confirm new publishing time" }),
    ).toBeNull();
  });
});

it("offers explicit initial-review cancellation and preserves its exact key after an uncertain response", async () => {
  const changed = vi.fn();
  const saved = {
    ...context(),
    state: "draft",
    canReschedule: false,
    media: { ...context().media, previewPath: null },
    reason:
      "This review is awaiting confirmation. Cancellation remains available.",
  };
  let attempts = 0;
  state.api.request.mockImplementation(async (path: string) => {
    if (path.endsWith("/editor")) return saved;
    if (path.endsWith("/cancel")) {
      if (++attempts === 1) throw Error("Response unavailable");
      return { placementId, revision: 1, state: "cancelled" };
    }
    throw Error("Unexpected initial review action");
  });
  render(<PlacementEditor placementId={placementId} onChanged={changed} />);
  fireEvent.click(screen.getByRole("button", { name: "Manage schedule" }));
  const cancel = await screen.findByRole("button", {
    name: "Cancel unconfirmed review",
  });
  expect(
    screen.queryByRole("button", { name: "Review new publishing time" }),
  ).toBeNull();
  fireEvent.click(cancel);
  await screen.findByText("Response unavailable");
  fireEvent.click(
    screen.getByRole("button", { name: "Close schedule editor" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Manage schedule" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel unconfirmed review" }),
  );
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  const calls = state.api.request.mock.calls.filter(([path]) =>
    String(path).endsWith("/cancel"),
  );
  expect(calls).toHaveLength(2);
  expect(calls[1]?.[1]).toEqual(calls[0]?.[1]);
  expect(JSON.parse(calls[0]?.[1].body)).toMatchObject({
    placementId,
    expectedRevision: 1,
    expectedState: "draft",
    requestKey: expect.any(String),
  });
  expect(
    screen.queryByRole("region", { name: "Manage saved placement" }),
  ).toBeNull();
});
it("keeps one pending cancellation through attempted reload and close", async () => {
  const changed = vi.fn();
  let finish!: (value: unknown) => void;
  state.api.request.mockImplementation(async (path: string) =>
    path.endsWith("/editor")
      ? { ...context(), state: "draft", canReschedule: false }
      : new Promise((resolve) => {
          finish = resolve;
        }),
  );
  render(<PlacementEditor placementId={placementId} onChanged={changed} />);
  const manage = screen.getByRole("button", { name: "Manage schedule" });
  fireEvent.click(manage);
  const cancel = await screen.findByRole("button", {
    name: "Cancel unconfirmed review",
  });
  fireEvent.click(cancel);
  const close = screen.getByRole("button", { name: "Close schedule editor" });
  for (const button of [manage, close, cancel]) {
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
  }
  expect(state.api.request).toHaveBeenCalledTimes(2);
  await act(async () =>
    finish({ placementId, revision: 1, state: "cancelled" }),
  );
  expect(changed).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Private original caption")).toBeNull();
  expect(manage.hasAttribute("disabled")).toBe(false);
});
it.each([
  {},
  { placementId: accountId, revision: 1, state: "cancelled" },
  { placementId, revision: 2, state: "cancelled" },
  { placementId, revision: 1, state: "scheduled" },
])("rejects an inconsistent cancellation response %j", async (body) => {
  const changed = vi.fn();
  state.api.request
    .mockResolvedValueOnce({
      ...context(),
      state: "draft",
      canReschedule: false,
    })
    .mockResolvedValueOnce(body);
  render(<PlacementEditor placementId={placementId} onChanged={changed} />);
  fireEvent.click(screen.getByRole("button", { name: "Manage schedule" }));
  const cancel = await screen.findByRole("button", {
    name: "Cancel unconfirmed review",
  });
  await act(async () => fireEvent.click(cancel));
  expect(changed).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain(
    "Cancellation could not be verified",
  );
  expect(cancel.hasAttribute("disabled")).toBe(false);
});
it("discards an old session's cancellation completion without closing the new editor", async () => {
  const changed = vi.fn();
  let finish!: (value: unknown) => void;
  state.api.request.mockImplementation(async (path: string) =>
    path.endsWith("/editor")
      ? context()
      : new Promise((resolve) => {
          finish = resolve;
        }),
  );
  const view = render(
    <PlacementEditor placementId={placementId} onChanged={changed} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Manage schedule" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel saved placement" }),
  );
  state.sessionId = "session-b";
  view.rerender(
    <PlacementEditor placementId={placementId} onChanged={changed} />,
  );
  expect(screen.queryByText("Private original caption")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Manage schedule" }));
  await screen.findByText("Private original caption");
  await act(async () =>
    finish({ placementId, revision: 1, state: "cancelled" }),
  );
  expect(changed).not.toHaveBeenCalled();
  expect(screen.getByText("Private original caption")).toBeTruthy();
});

it.each([false, true])(
  "preserves a held cancellation when creator details expire with explicit consent %s",
  async (approved) => {
    const changed = vi.fn();
    let finish!: (value: unknown) => void;
    state.api.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/editor")) return context();
      if (path.endsWith("/tiktok-creator-review")) return creator();
      if (path.endsWith("/cancel"))
        return new Promise((resolve) => {
          finish = resolve;
        });
      throw Error("Unexpected request");
    });
    render(<PlacementEditor placementId={placementId} onChanged={changed} />);
    fireEvent.click(screen.getByRole("button", { name: "Manage schedule" }));
    const read = await screen.findByRole("button", {
      name: "Read latest TikTok creator details",
    });
    vi.useFakeTimers();
    try {
      await act(async () => fireEvent.click(read));
      if (approved) {
        fireEvent.change(screen.getByLabelText("TikTok privacy"), {
          target: { value: "PUBLIC_TO_EVERYONE" },
        });
        fireEvent.click(screen.getByLabelText(/By posting, I agree/));
      }
      const cancel = screen.getByRole("button", {
        name: "Cancel saved placement",
      });
      fireEvent.click(cancel);
      await act(async () => vi.advanceTimersByTimeAsync(300001));
      expect(screen.getByText(/The creator details expired/)).toBeTruthy();
      for (const name of [
        "Cancel saved placement",
        "Manage schedule",
        "Close schedule editor",
        "Reload saved placement",
        "Review new publishing time",
      ]) {
        expect(screen.getByRole("button", { name })).toHaveProperty(
          "disabled",
          true,
        );
      }
      await act(async () =>
        finish({ placementId, revision: 1, state: "cancelled" }),
      );
      expect(changed).toHaveBeenCalledOnce();
      expect(screen.queryByText("Private original caption")).toBeNull();
      expect(
        state.api.request.mock.calls.filter(([path]) =>
          path.endsWith("/cancel"),
        ),
      ).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("keeps the exact cancellation retry after creator expiry and a lost reply without permitting a reschedule", async () => {
  const changed = vi.fn();
  let fail!: (cause: Error) => void;
  let attempts = 0;
  state.api.request.mockImplementation(async (path: string) => {
    if (path.endsWith("/editor")) return context();
    if (path.endsWith("/tiktok-creator-review")) return creator();
    if (path.endsWith("/cancel")) {
      if (++attempts === 1)
        return new Promise((_resolve, reject) => {
          fail = reject;
        });
      return { placementId, revision: 1, state: "cancelled" };
    }
    throw Error("Unexpected request");
  });
  render(<PlacementEditor placementId={placementId} onChanged={changed} />);
  fireEvent.click(screen.getByRole("button", { name: "Manage schedule" }));
  const read = await screen.findByRole("button", {
    name: "Read latest TikTok creator details",
  });
  vi.useFakeTimers();
  try {
    await act(async () => fireEvent.click(read));
    fireEvent.change(screen.getByLabelText("TikTok privacy"), {
      target: { value: "PUBLIC_TO_EVERYONE" },
    });
    fireEvent.click(screen.getByLabelText(/By posting, I agree/));
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel saved placement" }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(300001));
    await act(async () => fail(Error("Cancellation reply lost")));
    expect(screen.getByText("Cancellation reply lost")).toBeTruthy();
    expect(changed).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Review new publishing time" }),
    ).toHaveProperty("disabled", true);
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Cancel saved placement" }),
      ),
    );
    const calls = state.api.request.mock.calls.filter(([path]) =>
      path.endsWith("/cancel"),
    );
    expect(calls).toHaveLength(2);
    expect(calls[1][1].body).toBe(calls[0][1].body);
    expect(JSON.parse(calls[0][1].body)).toMatchObject({
      placementId,
      expectedRevision: 1,
      expectedState: "scheduled",
    });
    expect(changed).toHaveBeenCalledOnce();
    expect(screen.queryByText("Private original caption")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it.each(["review", "confirm"])(
  "fences pending review but preserves submitted %s outcome after actual consent expiry",
  async (kind) => {
    let finish!: (value: unknown) => void;
    const changed = vi.fn();
    const reviewedAt = context().scheduledAt.slice(0, 16) + ":00.000Z";
    const review = () => ({
      placementId,
      revision: 2,
      state: "draft",
      digest: "c".repeat(64),
      expiresAt: new Date(Date.now() + 900000).toISOString(),
      accountLabel: "Original creator",
      snapshot: {
        scheduledAt: reviewedAt,
        timeZone: "UTC",
        chosenOffset: "+00:00",
        caption: "Private original caption",
        disclosures: ["synthetic_media"],
      },
    });
    state.api.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/editor")) return context();
      if (path.endsWith("/tiktok-creator-review")) return creator();
      if (path.endsWith("/cancel"))
        return { placementId, revision: 2, state: "cancelled" };
      if (path.endsWith("/reschedule/review") && kind === "confirm")
        return review();
      if (path.endsWith("/reschedule/review") || path.endsWith("/confirm"))
        return new Promise((resolve) => {
          finish = resolve;
        });
      throw Error("Unexpected request");
    });
    render(<PlacementEditor placementId={placementId} onChanged={changed} />);
    fireEvent.click(screen.getByRole("button", { name: "Manage schedule" }));
    const read = await screen.findByRole("button", {
      name: "Read latest TikTok creator details",
    });
    vi.useFakeTimers();
    try {
      await act(async () => fireEvent.click(read));
      fireEvent.change(screen.getByLabelText("TikTok privacy"), {
        target: { value: "PUBLIC_TO_EVERYONE" },
      });
      fireEvent.click(screen.getByLabelText(/By posting, I agree/));
      await act(async () =>
        fireEvent.click(
          screen.getByRole("button", { name: "Review new publishing time" }),
        ),
      );
      if (kind === "confirm")
        fireEvent.click(
          screen.getByRole("button", { name: "Confirm new publishing time" }),
        );
      await act(async () => vi.advanceTimersByTimeAsync(300001));
      await act(async () =>
        finish(
          kind === "review"
            ? review()
            : {
                placementId,
                revision: 2,
                state: "scheduled",
                scheduledAt: review().snapshot.scheduledAt,
                jobId: "d7abc106-2a79-410d-bc25-d9756aa7224c",
              },
        ),
      );
      if (kind === "confirm") {
        expect(changed).toHaveBeenCalledTimes(2);
        expect(screen.queryByText("Private original caption")).toBeNull();
        return;
      }
      expect(changed).toHaveBeenCalledOnce();
      expect(changed).toHaveBeenCalledWith(
        expect.objectContaining({ revision: 2, scheduledAt: reviewedAt }),
      );
      expect(screen.getByText("Private original caption")).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Confirm new publishing time" }),
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: "Review new publishing time" }),
      ).toHaveProperty("disabled", true);
      expect(
        screen.queryByRole("button", { name: "Cancel saved placement" }),
      ).toBeNull();
      const cancel = screen.getByRole("button", {
        name: "Cancel unconfirmed review",
      });
      expect(cancel).toHaveProperty("disabled", false);
      await act(async () => fireEvent.click(cancel));
      const post = state.api.request.mock.calls.find(([path]) =>
        String(path).endsWith("/cancel"),
      );
      expect(JSON.parse(post?.[1]?.body)).toMatchObject({
        placementId,
        expectedRevision: 2,
        expectedState: "draft",
      });
      expect(changed).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(["actor", "workspace", "generation", "placement", "offline"])(
  "discards a held cancellation after %s replacement",
  async (change) => {
    const changed = vi.fn();
    let finish!: (value: unknown) => void;
    let currentPlacement = placementId;
    state.api.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/editor"))
        return { ...context(), placementId: currentPlacement };
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const view = render(
      <PlacementEditor placementId={currentPlacement} onChanged={changed} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Manage schedule" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel saved placement" }),
    );
    if (change === "actor") state.workspace.actorId = "actor-b";
    if (change === "workspace") state.workspace.id = accountId;
    if (change === "generation") state.workspace.generation++;
    if (change === "placement") currentPlacement = accountId;
    if (change === "offline") state.workspace.status = "error";
    view.rerender(
      <PlacementEditor placementId={currentPlacement} onChanged={changed} />,
    );
    expect(screen.queryByText("Private original caption")).toBeNull();
    if (change === "offline") {
      expect(
        screen.getByRole("button", { name: "Manage schedule" }),
      ).toHaveProperty("disabled", true);
      await act(async () =>
        finish({ placementId, revision: 1, state: "cancelled" }),
      );
      expect(changed).not.toHaveBeenCalled();
      state.workspace.status = "ready";
      return;
    }
    fireEvent.click(screen.getByRole("button", { name: "Manage schedule" }));
    await screen.findByText("Private original caption");
    await act(async () =>
      finish({ placementId, revision: 1, state: "cancelled" }),
    );
    expect(changed).not.toHaveBeenCalled();
    expect(screen.getByText("Private original caption")).toBeTruthy();
  },
);

describe("submitted confirmation outcome after creator expiry", () => {
  const btn = (label: string) =>
    screen.queryByRole("button", { name: label }) as HTMLButtonElement | null;
  const hit = (label: string) =>
    fireEvent.click(screen.getByRole("button", { name: label }));
  const writes = (segment: string) =>
    state.api.request.mock.calls
      .filter(([path]) => path.endsWith(`/${segment}`))
      .map(([, init]) => init.body);
  const confirmLabel = "Confirm new publishing time",
    retryLabel = "Retry saved confirmation";
  const changed = vi.fn();
  async function reviewSetup() {
    changed.mockReset();
    const saved = context(),
      scheduledAt =
        new Date(Date.now() + 7200000).toISOString().slice(0, 16) + ":00.000Z";
    let finish!: (arg: unknown) => void, deny!: (e: Error) => void;
    state.api.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/editor")) return saved;
      if (path.endsWith("/tiktok-creator-review")) return creator();
      if (path.endsWith("/reschedule/review"))
        return {
          placementId,
          revision: 2,
          state: "draft",
          digest: "c".repeat(64),
          expiresAt: new Date(Date.now() + 300000).toISOString(),
          accountLabel: "Original creator",
          snapshot: { ...saved, scheduledAt },
        };
      if (path.endsWith("/confirm"))
        return new Promise((resolve, reject) => {
          finish = resolve;
          deny = reject;
        });
      if (path.endsWith("/cancel"))
        return { placementId, revision: 2, state: "cancelled" };
      throw Error("Unexpected request");
    });
    render(<PlacementEditor placementId={placementId} onChanged={changed} />);
    hit("Manage schedule");
    await screen.findByRole("button", {
      name: "Read latest TikTok creator details",
    });
    vi.useFakeTimers();
    await act(async () => hit("Read latest TikTok creator details"));
    fireEvent.change(screen.getByLabelText("TikTok privacy"), {
      target: { value: "PUBLIC_TO_EVERYONE" },
    });
    fireEvent.click(screen.getByLabelText(/By posting, I agree/));
    fireEvent.change(screen.getByLabelText("New local publishing time"), {
      target: { value: scheduledAt.slice(0, 16) },
    });
    await act(async () => hit("Review new publishing time"));
    expect(!!btn(confirmLabel)).toBe(true);
    expect(changed).toHaveBeenCalledOnce();
    changed.mockClear();
    const receipt = {
      placementId,
      revision: 2,
      state: "scheduled",
      scheduledAt,
      jobId: "d7abc106-2a79-410d-bc25-d9756aa7224c",
    };
    return {
      succeed: async (v: unknown = receipt) => await act(async () => finish(v)),
      fail: async (status = 0) =>
        await act(async () =>
          deny(Object.assign(Error("confirmation failed"), { status })),
        ),
      receipt,
    };
  }
  afterEach(() => vi.useRealTimers());
  it.each([
    "success",
    "lost",
    "503",
    "408",
    "409",
    "already-lost",
    "retry-lost",
    "retry-success",
    "not-sent",
  ])("creator expires with confirmation %s", async (mode) => {
    const r = await reviewSetup();
    if (mode !== "not-sent") hit(confirmLabel);
    if (mode === "already-lost" || mode.startsWith("retry")) {
      await r.fail();
      expect(!!btn(retryLabel)).toBe(true);
      if (mode.startsWith("retry")) hit(retryLabel);
    }
    const before = writes("confirm").length;
    await act(async () => vi.advanceTimersByTimeAsync(300001));
    expect(screen.getByText(/creator details expired/)).toBeTruthy();
    expect(writes("confirm")).toHaveLength(before);
    expect(!!btn("Manage schedule")?.disabled).toBe(
      mode !== "not-sent" && mode !== "already-lost",
    );
    if (mode === "success" || mode === "retry-success") await r.succeed();
    else if (!["not-sent", "already-lost"].includes(mode))
      await r.fail(Number(mode) || 0);
    const retry = btn(retryLabel);
    if (mode === "not-sent") {
      expect(writes("confirm")).toHaveLength(0);
      expect(btn(confirmLabel)).toBeNull();
      return;
    }
    if (mode === "success" || mode === "retry-success") {
      expect(changed).toHaveBeenCalledTimes(1);
      expect(btn(retryLabel)).toBeNull();
      return;
    }
    if (mode === "409") {
      expect(!!screen.queryByText("confirmation failed")).toBe(true);
      expect(retry).toBeNull();
      return;
    }
    expect(!!retry).toBe(true);
    hit(retryLabel);
    expect(writes("confirm").at(-1)).toBe(writes("confirm")[0]);
    await r.succeed();
    expect(changed).toHaveBeenCalledTimes(1);
  });
  it.each([
    "other placement",
    "wrong state",
    "wrong revision",
    "empty receipt",
    "wrong time",
    "missing job",
    "invalid job",
    "invalid time",
    "valid receipt",
  ])("confirm readback with %s", async (mode) => {
    const r = await reviewSetup();
    hit(confirmLabel);
    const ack =
      mode === "other placement"
        ? { ...r.receipt, placementId: mediaId }
        : mode === "wrong state"
          ? { ...r.receipt, state: "cancelled" }
          : mode === "wrong revision"
            ? { ...r.receipt, revision: 3 }
            : mode === "empty receipt"
              ? {}
              : mode === "wrong time"
                ? {
                    ...r.receipt,
                    scheduledAt: new Date(
                      Date.parse(r.receipt.scheduledAt) + 1,
                    ).toISOString(),
                  }
                : mode === "missing job"
                  ? { ...r.receipt, jobId: undefined }
                  : mode === "invalid job"
                    ? { ...r.receipt, jobId: "job" }
                    : mode === "invalid time"
                      ? { ...r.receipt, scheduledAt: "tomorrow" }
                      : r.receipt;
    await r.succeed(ack);
    expect(changed.mock.calls.length).toBe(mode === "valid receipt" ? 1 : 0);
    expect(!!btn(retryLabel)).toBe(mode !== "valid receipt");
  });
  it("blocks competing cancellation in actual uncertain confirmation UI", async () => {
    const r = await reviewSetup();
    hit(confirmLabel);
    await r.fail();
    const cancel = btn("Cancel unconfirmed review");
    if (cancel) fireEvent.click(cancel);
    expect(writes("cancel")).toHaveLength(0);
    expect(!!btn(retryLabel)).toBe(true);
    expect(!cancel || cancel.disabled).toBe(true);
  });
});

describe("a submitted reschedule changes the placement before confirmation", () => {
  const at = "2027-05-24T10:15:00Z";
  const saved = () => ({
    ...context(),
    mode: "youtube_shorts",
    tiktokChoices: null,
  });
  async function begin() {
    const changed = vi.fn();
    let finish!: (v: unknown) => void, deny!: (cause: Error) => void;
    const result = {
      placementId,
      state: "draft",
      revision: 2,
      digest: "c".repeat(64),
      accountLabel: "Original creator",
      expiresAt: new Date(Date.now() + 600000).toISOString(),
      snapshot: { ...saved(), scheduledAt: at },
    };
    state.api.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/editor")) return saved();
      if (path.endsWith("/reschedule/review"))
        return new Promise((resolve, reject) => {
          finish = resolve;
          deny = reject;
        });
      throw Error("Unexpected additional command");
    });
    const props = { placementId, onChanged: changed };
    const view = render(<PlacementEditor {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Manage schedule" }));
    const local = await screen.findByLabelText("New local publishing time");
    fireEvent.change(local, { target: { value: at.slice(0, 16) } });
    fireEvent.click(
      screen.getByRole("button", { name: "Review new publishing time" }),
    );
    return {
      view,
      props,
      changed,
      result,
      finish: async (value: unknown) => act(async () => finish(value)),
      deny: async (status: number) =>
        act(async () =>
          deny(Object.assign(Error("No review receipt"), { status })),
        ),
    };
  }
  const button = (name: string) =>
    screen.queryByRole("button", { name }) as HTMLButtonElement | null;
  it.each([
    "state",
    "missing",
    "revision",
    "other",
    "instant",
    "offset",
    "zone",
    "lost",
    "503",
    "408",
  ] as const)(
    "requires a fresh read after %s and prevents old cancellation",
    async (mode) => {
      const h = await begin();
      const { result } = h;
      switch (mode) {
        case "state":
          await h.finish({ ...result, state: "scheduled" });
          break;
        case "missing":
          await h.finish({ ...result, state: undefined });
          break;
        case "revision":
          await h.finish({ ...result, revision: 3 });
          break;
        case "other":
          await h.finish({ ...result, placementId: accountId });
          break;
        case "instant":
          await h.finish({
            ...result,
            snapshot: {
              ...result.snapshot,
              scheduledAt: "2027-05-24T10:15:00.000001Z",
            },
          });
          break;
        case "offset":
          await h.finish({
            ...result,
            snapshot: { ...result.snapshot, chosenOffset: "-07:00" },
          });
          break;
        case "zone":
          await h.finish({
            ...result,
            snapshot: { ...result.snapshot, timeZone: "Europe/London" },
          });
          break;
        default:
          await h.deny(Number(mode) || 0);
      }
      expect(button("Cancel saved placement")?.disabled).not.toBe(false);
      expect(button("Cancel unconfirmed review")?.disabled).not.toBe(false);
      expect(button("Review new publishing time")?.disabled).not.toBe(false);
      expect(button("Confirm new publishing time")).toBeNull();
      expect(screen.getByRole("alert").textContent).toMatch(/reload/i);
      expect(h.changed).toHaveBeenCalledOnce();
      expect(state.api.request).toHaveBeenCalledTimes(2);
      expect(button("Reload saved placement")?.disabled).toBe(false);
    },
  );
  it("keeps the editor for an in-flight review and accepts the matching draft only", async () => {
    const h = await begin();
    for (const name of [
      "Cancel saved placement",
      "Manage schedule",
      "Close schedule editor",
      "Reload saved placement",
    ])
      expect(button(name)?.disabled).toBe(true);
    await h.finish({
      ...h.result,
      snapshot: {
        ...h.result.snapshot,
        scheduledAt: "2027-05-24T11:15:00+01:00",
      },
    });
    expect(button("Cancel saved placement")).toBeNull();
    expect(button("Cancel unconfirmed review")?.disabled).toBe(false);
    expect(button("Confirm new publishing time")?.disabled).toBe(false);
    expect(h.changed).toHaveBeenCalledOnce();
  });
  it("retains a committed draft without authorizing a confirmation after the server review expires", async () => {
    const h = await begin();
    await h.finish({
      ...h.result,
      expiresAt: new Date(Date.now() - 1).toISOString(),
    });
    expect(button("Confirm new publishing time")).toBeNull();
    expect(button("Cancel unconfirmed review")?.disabled).toBe(false);
    expect(h.changed).toHaveBeenCalledOnce();
    h.view.rerender(
      <PlacementEditor
        {...h.props}
        observedPlacement={{ placementId, revision: 2, state: "scheduled" }}
      />,
    );
    expect(button("Cancel unconfirmed review")?.disabled).not.toBe(false);
    expect(button("Review new publishing time")?.disabled).not.toBe(false);
  });
  it("suppresses late draft results from the previous workspace generation", async () => {
    const h = await begin();
    state.workspace.generation++;
    h.view.rerender(<PlacementEditor {...h.props} />);
    await h.finish(h.result);
    expect(button("Confirm new publishing time")).toBeNull();
    expect(button("Cancel unconfirmed review")).toBeNull();
    expect(h.changed).not.toHaveBeenCalled();
  });
});

describe("reopen an original YouTube review", () => {
  function reviewed() {
    return {
      ...context(),
      state: "draft",
      mode: "youtube_shorts",
      canReschedule: false,
      tiktokChoices: null,
      initialApproval: {
        digest: "a".repeat(64),
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        creativeVersionId: "5d4f2881-cbb7-4f73-bd31-ad3736048be9",
        mediaBytes: 8377,
        mediaContentType: "video/mp4",
        madeForKids: false,
        notifySubscribers: true,
        duplicateRiskCount: 2,
        campaignId: "f4815488-bc4c-42fb-aafd-ac8c822b7f29",
        campaignVersion: 7,
      },
    };
  }
  const approvalName = "Approve this YouTube schedule";
  const approval = () => screen.queryByRole("button", { name: approvalName });
  const ack = () =>
    screen.getByRole("checkbox", {
      name: /I approve this one public YouTube post/,
    });
  async function open() {
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Manage schedule" })),
    );
  }
  function confirmed(saved: ReturnType<typeof reviewed>) {
    return {
      placementId,
      revision: saved.revision,
      state: "scheduled",
      scheduledAt: saved.scheduledAt,
      jobId: "f0826afd-3d9a-43d4-94b7-9df1a8801057",
    };
  }
  it("requires explicit single-destination approval of the exact saved details and never writes from a read", async () => {
    const saved = reviewed(),
      changed = vi.fn();
    state.api.request
      .mockResolvedValueOnce(saved)
      .mockResolvedValueOnce(saved)
      .mockResolvedValueOnce(confirmed(saved));
    render(<PlacementEditor placementId={placementId} onChanged={changed} />);
    await open();
    const details = screen.getByRole("region", {
      name: "Saved YouTube review",
    });
    for (const text of [
      saved.scheduledAt,
      saved.timeZone,
      saved.chosenOffset,
      mediaId,
      "video/mp4",
      "8377",
      "Not made for kids",
      "Subscriber notifications enabled",
      "2 open deliveries",
      saved.initialApproval.campaignId,
      "revision 7",
    ])
      expect(details.textContent).toContain(text);
    expect(approval()).toHaveProperty("disabled", true);
    fireEvent.click(ack());
    expect(approval()).toHaveProperty("disabled", false);
    fireEvent.click(
      screen.getByRole("button", { name: "Close schedule editor" }),
    );
    await open();
    expect(ack()).toHaveProperty("checked", false);
    expect(approval()).toHaveProperty("disabled", true);
    expect(state.api.request).toHaveBeenCalledTimes(2);
    fireEvent.click(ack());
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: approvalName })),
    );
    expect(changed).toHaveBeenCalledTimes(1);
    const [path, options] = state.api.request.mock.calls[2];
    expect(path).toBe(
      "/api/publishing/workspaces/:workspaceId/placements/confirm",
    );
    expect(options.method).toBe("POST");
    expect(JSON.parse(options.body)).toEqual({
      placementId,
      expectedRevision: 1,
      reviewDigest: saved.initialApproval.digest,
      requestKey: expect.any(String),
    });
  });
  it.each([
    ["first", 409],
    ["retry", 409],
    ["first", 403],
    ["retry", 404],
  ] as const)(
    "withdraws approval after a %s cancellation refusal (%i) until fresh readback",
    async (attempt, status) => {
      const saved = reviewed(),
        changed = vi.fn();
      state.api.request.mockResolvedValueOnce(saved);
      if (attempt === "retry")
        state.api.request.mockRejectedValueOnce(Error("Lost response"));
      const reason = "Placement changed or is no longer safely cancellable.";
      state.api.request
        .mockRejectedValueOnce(Object.assign(Error(reason), { status }))
        .mockResolvedValueOnce(saved);
      render(<PlacementEditor placementId={placementId} onChanged={changed} />);
      await open();
      fireEvent.click(ack());
      expect(approval()).toHaveProperty("disabled", false);
      const click = async (name: string) =>
        act(async () => fireEvent.click(screen.getByRole("button", { name })));
      await click("Cancel unconfirmed review");
      if (attempt === "retry") {
        expect(approval()).toBeNull();
        await click("Retry saved cancellation");
        expect(state.api.request.mock.calls[2]).toEqual(
          state.api.request.mock.calls[1],
        );
      }
      expect(screen.getByText(reason)).toBeTruthy();
      expect(approval()).toBeNull();
      expect(
        screen.getByRole("button", { name: "Cancel unconfirmed review" }),
      ).toHaveProperty("disabled", true);
      expect(changed).not.toHaveBeenCalled();
      await open();
      expect(ack()).toHaveProperty("checked", false);
      expect(approval()).toHaveProperty("disabled", true);
      expect(
        state.api.request.mock.calls.some(([path]) =>
          String(path).endsWith("/confirm"),
        ),
      ).toBe(false);
    },
  );
  it.each(["preview", "approval"])(
    "rechecks a restored %s after a lost cancellation and definitive refusal",
    async (missing) => {
      const saved = reviewed();
      const original = {
        ...saved,
        initialApproval: undefined,
        ...(missing === "preview"
          ? { media: { ...saved.media, previewPath: null } }
          : {}),
      };
      const stale = "Placement changed or is no longer safely cancellable.";
      state.api.request
        .mockResolvedValueOnce(original)
        .mockRejectedValueOnce(Error("Lost cancellation"))
        .mockResolvedValueOnce(saved)
        .mockRejectedValueOnce(Object.assign(Error(stale), { status: 409 }))
        .mockResolvedValueOnce(saved);
      const click = async (name: string) =>
        act(async () => fireEvent.click(screen.getByRole("button", { name })));
      render(<PlacementEditor placementId={placementId} />);
      await open();
      expect(approval()).toBeNull();
      await click("Cancel unconfirmed review");
      await click("Reload saved placement");
      expect(approval()).toBeNull();
      await click("Retry saved cancellation");
      expect(state.api.request.mock.calls[3]).toEqual(
        state.api.request.mock.calls[1],
      );
      expect(screen.getByText(stale)).toBeTruthy();
      expect(approval()).toBeNull();
      await click("Reload saved placement");
      expect(ack()).toHaveProperty("checked", false);
      expect(approval()).toHaveProperty("disabled", true);
    },
  );
  it("refuses a new approval at its deadline but preserves an exact submitted confirmation", async () => {
    const saved = reviewed(),
      changed = vi.fn();
    state.api.request
      .mockResolvedValueOnce(saved)
      .mockRejectedValueOnce(Error("Reply lost"))
      .mockResolvedValueOnce(confirmed(saved));
    render(<PlacementEditor placementId={placementId} onChanged={changed} />);
    await open();
    fireEvent.click(ack());
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: approvalName })),
    );
    expect(changed).not.toHaveBeenCalled();
    expect(approval()?.hasAttribute("disabled") ?? true).toBe(true);
    expect(
      screen.getByRole("button", { name: "Cancel unconfirmed review" }),
    ).toHaveProperty("disabled", true);
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse(saved.initialApproval.expiresAt));
    try {
      await act(async () =>
        fireEvent.click(
          screen.getByRole("button", { name: "Retry saved confirmation" }),
        ),
      );
      expect(state.api.request.mock.calls[2]).toEqual(
        state.api.request.mock.calls[1],
      );
      expect(changed).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });
  it.each([
    "other mode",
    "other placement",
    "other media",
    "other offset",
    "scheduled",
    "mixed action",
    "foreign scope",
    "malformed digest",
    "wrong audience",
  ])("withholds initial confirmation for %s", async (wrong) => {
    const item = reviewed();
    switch (wrong) {
      case "other mode":
        item.mode = "tiktok_direct";
        break;
      case "other placement":
        item.placementId = mediaId;
        break;
      case "other media":
        item.media.id = placementId;
        break;
      case "other offset":
        item.chosenOffset = "+06:00";
        break;
      case "scheduled":
        item.state = "scheduled";
        break;
      case "mixed action":
        item.canReschedule = true;
        break;
      case "foreign scope":
        item.workspaceId = placementId;
        break;
      case "malformed digest":
        item.initialApproval.digest = "z".repeat(64);
        break;
      case "wrong audience":
        item.audience = "private";
        break;
    }
    state.api.request.mockResolvedValueOnce(item);
    render(<PlacementEditor placementId={placementId} />);
    await open();
    expect(approval()).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(state.api.request).toHaveBeenCalledTimes(1);
  });
  it("retires a fresh approval on its own deadline and keeps cancellation independent", async () => {
    vi.useFakeTimers();
    try {
      const item = reviewed();
      item.initialApproval.expiresAt = new Date(
        Date.now() + 5000,
      ).toISOString();
      state.api.request.mockResolvedValueOnce(item);
      render(<PlacementEditor placementId={placementId} />);
      await open();
      fireEvent.click(ack());
      expect(approval()).toHaveProperty("disabled", false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(approval()).toBeNull();
      expect(
        screen.getByRole("button", { name: "Cancel unconfirmed review" }),
      ).toHaveProperty("disabled", false);
      expect(state.api.request).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it("keeps the same uncertain confirmation across close and a newer authoritative scheduled read", async () => {
    const item = reviewed();
    const later = {
      ...context(),
      scheduledAt: item.scheduledAt,
      mode: item.mode,
      tiktokChoices: null,
    };
    state.api.request
      .mockResolvedValueOnce(item)
      .mockRejectedValueOnce(Error("Reply lost"))
      .mockResolvedValueOnce(later)
      .mockResolvedValueOnce(confirmed(item));
    const changed = vi.fn();
    render(<PlacementEditor placementId={placementId} onChanged={changed} />);
    await open();
    fireEvent.click(ack());
    const click = async (name: string) =>
      act(async () => fireEvent.click(screen.getByRole("button", { name })));
    await click(approvalName);
    await click("Close schedule editor");
    await open();
    expect(approval()).toBeNull();
    expect(
      screen.getByRole("button", { name: "Cancel saved placement" }),
    ).toHaveProperty("disabled", true);
    await click("Retry saved confirmation");
    expect(state.api.request.mock.calls[3]).toEqual(
      state.api.request.mock.calls[1],
    );
    expect(changed).toHaveBeenCalledTimes(1);
  });
  it.each([
    "expired",
    "elapsed time",
    "changed row",
    "different actor",
    "pending cancellation",
    "server conflict",
  ])("withdraws fresh approval after %s", async (reason) => {
    const saved = reviewed();
    if (reason === "elapsed time")
      saved.scheduledAt = new Date(Date.now() + 125000).toISOString();
    state.api.request
      .mockResolvedValueOnce(saved)
      .mockRejectedValueOnce(
        reason === "server conflict"
          ? Object.assign(Error("Changed"), { status: 409 })
          : Error("No reply"),
      );
    const view = render(<PlacementEditor placementId={placementId} />);
    await open();
    fireEvent.click(ack());
    let writes = 0;
    if (reason === "expired" || reason === "elapsed time") {
      const clock = vi
        .spyOn(Date, "now")
        .mockReturnValue(
          Date.parse(
            reason === "expired"
              ? saved.initialApproval.expiresAt
              : saved.scheduledAt,
          ),
        );
      try {
        await act(async () =>
          fireEvent.click(screen.getByRole("button", { name: approvalName })),
        );
      } finally {
        clock.mockRestore();
      }
    } else if (reason === "changed row") {
      view.rerender(
        <PlacementEditor
          placementId={placementId}
          observedPlacement={{ placementId, revision: 1, state: "scheduled" }}
        />,
      );
    } else if (reason === "different actor") {
      state.workspace.actorId = "actor-b";
      view.rerender(<PlacementEditor placementId={placementId} />);
      expect(screen.queryByText(saved.caption)).toBeNull();
    } else {
      writes = 1;
      await act(async () =>
        fireEvent.click(
          screen.getByRole("button", {
            name:
              reason === "pending cancellation"
                ? "Cancel unconfirmed review"
                : approvalName,
          }),
        ),
      );
    }
    expect(approval()?.hasAttribute("disabled") ?? true).toBe(true);
    expect(state.api.request).toHaveBeenCalledTimes(writes + 1);
  });
});
