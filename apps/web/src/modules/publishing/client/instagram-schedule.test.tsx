// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SchedulePlacement } from "./schedule-placement";

const { api, workspace } = vi.hoisted(() => ({
  api: {
    request: vi.fn<(path: string, init?: RequestInit) => Promise<unknown>>(),
    isCurrent: () => true,
  },
  workspace: {
    status: "ready",
    id: "owned-workspace",
    actorId: "owned-actor",
    generation: 1,
  },
}));
vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspace: () => workspace,
  useWorkspaceApi: () => api,
}));
const options = {
  workspaceId: "owned-workspace",
  creativeVersionId: "owned-variant",
  accounts: [
    {
      id: "owned-account",
      revision: "8",
      provider: "instagram",
      displayName: "Existing account",
      handle: null,
      status: "connected",
      grantedScopes: [],
      capabilities: [
        { mode: "instagram_reels", available: true, reason: "ready" },
      ],
    },
  ],
  campaigns: [
    {
      id: "approved-campaign",
      version: 2,
      briefId: "approved-brief",
      label: "Approved campaign",
    },
  ],
  media: [
    {
      id: "new-approved-copy",
      assetVersion: "3",
      mime: "video/mp4",
      byteSize: 1234,
      durationMs: 4000,
      derivedApprovalId: "distinct-approval",
    },
  ],
  mandatoryDisclosures: ["synthetic_media"],
};
const result = {
  placementId: "placement",
  revision: 1,
  digest: "d".repeat(64),
  expiresAt: "2099-01-01T00:00:00Z",
  accountLabel: "Existing account",
  snapshot: {
    creativeVersionId: "owned-variant",
    mediaId: "new-approved-copy",
    assetVersion: "3",
    mediaContentType: "video/mp4",
    mediaBytes: 1234,
    accountId: "owned-account",
    mode: "instagram_reels",
    caption: "Current approved caption #existing",
    audience: "public",
    disclosures: ["synthetic_media"],
    providerOptions: {},
    scheduledAt: "2099-01-02T10:00:00Z",
    timeZone: "UTC",
    chosenOffset: "+00:00",
    campaignId: "approved-campaign",
  },
};
async function form() {
  render(
    <SchedulePlacement
      creativeVersionId="owned-variant"
      caption="Current approved caption #existing"
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Schedule post" }));
  await screen.findByLabelText("Ready video");
  fireEvent.change(screen.getByLabelText("Publishing mode"), {
    target: { value: "instagram_reels" },
  });
  fireEvent.change(screen.getByLabelText("Approved campaign (required)"), {
    target: { value: "approved-campaign" },
  });
  fireEvent.change(screen.getByLabelText("Existing approved caption hashtag"), {
    target: { value: "#existing" },
  });
  fireEvent.change(screen.getByLabelText("Local date and time"), {
    target: { value: "2099-01-02T10:00" },
  });
  fireEvent.click(
    screen.getByLabelText("I understand this post will be public."),
  );
  fireEvent.click(screen.getByLabelText("AI-generated media"));
}
beforeEach(() => {
  api.request.mockReset();
  api.request.mockImplementation((path) =>
    path.includes("options?")
      ? Promise.resolve(options)
      : Promise.resolve(result),
  );
});
afterEach(cleanup);
it("mounts genuine reviewed selection fields with account CAS and the existing caption hashtag, retaining original key after transport loss", async () => {
  let lost = true;
  api.request.mockImplementation((path) => {
    if (path.includes("options?")) return Promise.resolve(options);
    if (lost) {
      lost = false;
      return Promise.reject(new Error("Transport lost"));
    }
    return Promise.resolve(result);
  });
  await form();
  expect(
    (screen.getByLabelText("Caption") as HTMLTextAreaElement).readOnly,
  ).toBe(true);
  expect(screen.queryByRole("option", { name: "#inserted" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
  await screen.findByRole("heading", { name: "Review snapshot" });
  const calls = api.request.mock.calls.filter(([path]) =>
      path.endsWith("placements/review"),
    ),
    first = JSON.parse(String(calls[0]?.[1]?.body)),
    second = JSON.parse(String(calls[1]?.[1]?.body));
  expect(first.requestKey).toBe(second.requestKey);
  expect(second).toMatchObject({
    mode: "instagram_reels",
    caption: "Current approved caption #existing",
    mediaId: "new-approved-copy",
    instagramReview: {
      derivedApprovalId: "distinct-approval",
      selectedHashtag: "#existing",
      expectedAccountRevision: "8",
    },
  });
  expect(second).not.toHaveProperty("tiktokDirectConsent");
});
it("requires explicit fresh-review action after permanent expiration, then replaces the key instead of endlessly replaying the expired original", async () => {
  let expired = true;
  api.request.mockImplementation((path) => {
    if (path.includes("options?")) return Promise.resolve(options);
    if (expired) {
      expired = false;
      return Promise.reject(
        Object.assign(new Error("Start a fresh review"), {
          fields: { instagramReview: "refresh_required", reason: "expired" },
        }),
      );
    }
    return Promise.resolve(result);
  });
  await form();
  fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
  await screen.findByRole("button", { name: "Start fresh Instagram review" });
  expect(
    (
      screen.getByRole("button", {
        name: "Review schedule",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(
    api.request.mock.calls.filter(([path]) =>
      path.endsWith("placements/review"),
    ),
  ).toHaveLength(1);
  fireEvent.click(
    screen.getByRole("button", { name: "Start fresh Instagram review" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Review schedule" }));
  await screen.findByRole("heading", { name: "Review snapshot" });
  const calls = api.request.mock.calls.filter(([path]) =>
    path.endsWith("placements/review"),
  );
  expect(JSON.parse(String(calls[0]?.[1]?.body)).requestKey).not.toBe(
    JSON.parse(String(calls[1]?.[1]?.body)).requestKey,
  );
});

it("quarantines a child approval across actual modal close/reopen and retries its original body/key", async () => {
  const variant = "20000000-0000-4000-8000-000000000001",
    sourceId = "10000000-0000-4000-8000-000000000001",
    copyId = "30000000-0000-4000-8000-000000000001";
  const sourceOptions = {
    ...options,
    creativeVersionId: variant,
    media: [
      {
        id: sourceId,
        assetVersion: "2",
        mime: "video/mp4",
        byteSize: 1000,
        durationMs: 4000,
      },
    ],
  };
  const currentPreview = {
    variantVersion: 3,
    annotationRevisionId: "50000000-0000-4000-8000-000000000001",
    annotationHeadVersion: 4,
    sourceVersion: "a".repeat(64),
    caption: "Actual copy #existing",
  };
  let resolve!: (value: unknown) => void;
  let approvalCalls = 0;
  api.request.mockImplementation((path, init) => {
    if (path.includes("options?")) return Promise.resolve(sourceOptions);
    if (path.endsWith("/instagram-copy"))
      return Promise.resolve({
        state: "ready",
        media: {
          id: copyId,
          version: 1,
          mimeType: "video/mp4",
          bytes: 4321,
          durationMs: 4000,
        },
      });
    if (path.includes("/instagram-copy/approval?"))
      return Promise.resolve(currentPreview);
    if (path.endsWith("/instagram-copy/approval") && init?.method === "POST")
      return ++approvalCalls === 1
        ? new Promise((done) => {
            resolve = done;
          })
        : Promise.resolve({
            approvalId: "40000000-0000-4000-8000-000000000001",
          });
    throw new Error("unexpected_controlled_request");
  });
  render(
    <SchedulePlacement
      creativeVersionId={variant}
      caption="Actual copy #existing"
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Schedule post" }));
  await screen.findByLabelText("Ready video");
  fireEvent.change(screen.getByLabelText("Publishing mode"), {
    target: { value: "instagram_reels" },
  });
  expect(screen.getByLabelText("Approved campaign (required)")).toBeTruthy();
  expect(screen.queryByLabelText("Approved campaign (optional)")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare new Instagram copy" }),
  );
  await screen.findByText(currentPreview.caption, { selector: "p" });
  fireEvent.click(
    screen.getByLabelText(
      "I reviewed this new video and its caption and approve this exact copy for Instagram.",
    ),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Approve and select new copy" }),
  );
  await waitFor(() => expect(approvalCalls).toBe(1));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Schedule post" }));
  await screen.findByLabelText("Ready video");
  fireEvent.change(screen.getByLabelText("Publishing mode"), {
    target: { value: "instagram_reels" },
  });
  await screen.findByText(currentPreview.caption, { selector: "p" });
  expect(
    (screen.getByLabelText("Ready video") as HTMLSelectElement).value,
  ).toBe(sourceId);
  await act(async () =>
    resolve({ approvalId: "40000000-0000-4000-8000-000000000001" }),
  );
  expect(
    (screen.getByLabelText("Ready video") as HTMLSelectElement).value,
  ).toBe(sourceId);
  expect(approvalCalls).toBe(1);
  fireEvent.click(
    screen.getByLabelText(
      "I reviewed this new video and its caption and approve this exact copy for Instagram.",
    ),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Approve and select new copy" }),
  );
  await waitFor(() =>
    expect(
      (screen.getByLabelText("Ready video") as HTMLSelectElement).value,
    ).toBe(copyId),
  );
  const posts = api.request.mock.calls.filter(
    ([path, init]) =>
      path.endsWith("/instagram-copy/approval") && init?.method === "POST",
  );
  expect(posts).toHaveLength(2);
  expect(posts[1]?.[1]?.body).toBe(posts[0]?.[1]?.body);
  expect(new Headers(posts[1]?.[1]?.headers).get("Idempotency-Key")).toBe(
    new Headers(posts[0]?.[1]?.headers).get("Idempotency-Key"),
  );
});
