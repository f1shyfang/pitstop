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
import { ApiError } from "@/lib/client/api-fetch";
import {
  createInstagramCopyRequestIdentity,
  InstagramCopyReview,
} from "./instagram-copy-review";

const { api, workspace } = vi.hoisted(() => ({
  api: {
    request: vi.fn<(path: string, init?: RequestInit) => Promise<unknown>>(),
    isCurrent: vi.fn(() => true),
  },
  workspace: {
    status: "ready",
    id: "workspace-one",
    actorId: "actor-one",
    generation: 1,
  },
}));
vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspace: () => workspace,
  useWorkspaceApi: () => api,
}));
const source = {
    id: "10000000-0000-4000-8000-000000000001",
    assetVersion: "2",
  },
  creativeVersionId = "20000000-0000-4000-8000-000000000001",
  media = {
    id: "30000000-0000-4000-8000-000000000001",
    version: 1,
    mimeType: "video/mp4",
    bytes: 4321,
    durationMs: 4000,
  },
  approvalId = "40000000-0000-4000-8000-000000000001",
  annotationId = "50000000-0000-4000-8000-000000000001";
const preview = {
  variantVersion: 3,
  annotationRevisionId: annotationId,
  annotationHeadVersion: 4,
  sourceVersion: "a".repeat(64),
  caption: "The actual new copy #existing",
};
beforeEach(() => {
  api.request.mockReset();
  api.isCurrent.mockReturnValue(true);
  workspace.id = "workspace-one";
  workspace.actorId = "actor-one";
  workspace.generation = 1;
});
afterEach(cleanup);
it("requires viewing and explicit distinct approval, sends genuine copy/CAS command shapes and selects only returned NEW identity", async () => {
  const approved = vi.fn();
  api.request
    .mockResolvedValueOnce({ state: "ready", media })
    .mockResolvedValueOnce(preview)
    .mockResolvedValueOnce({ approvalId });
  render(
    <InstagramCopyReview
      creativeVersionId={creativeVersionId}
      source={source}
      onApproved={approved}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare new Instagram copy" }),
  );
  await screen.findByText(preview.caption);
  expect(approved).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "Approve and select new copy" }),
  );
  expect(api.request).toHaveBeenCalledTimes(2);
  expect(
    (screen.getByLabelText("New Instagram copy") as HTMLVideoElement).src,
  ).toContain(`/creative/media/${media.id}/preview?version=1`);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(
    screen.getByRole("button", { name: "Approve and select new copy" }),
  );
  await waitFor(() => expect(approved).toHaveBeenCalledOnce());
  const [preparePath, prepareInit] = api.request.mock.calls[0]!,
    [approvalPath, approvalInit] = api.request.mock.calls[2]!;
  expect(preparePath).toContain(`/media/${source.id}/instagram-copy`);
  expect(JSON.parse(String(prepareInit?.body))).toEqual({
    expectedVersion: 2,
    sourceCreativeVersionId: creativeVersionId,
    consent: "prepare_new_instagram_compatible_copy_v1",
  });
  expect(approvalPath).toContain(`/media/${media.id}/instagram-copy/approval`);
  expect(JSON.parse(String(approvalInit?.body))).toEqual({
    creativeVersionId,
    expectedVariantVersion: 3,
    expectedAnnotationRevisionId: annotationId,
    expectedAnnotationHeadVersion: 4,
    expectedSourceVersion: "a".repeat(64),
    consent: "approve_instagram_derived_copy_v1",
  });
  expect(approved).toHaveBeenCalledWith({
    id: media.id,
    assetVersion: "1",
    mime: "video/mp4",
    byteSize: 4321,
    durationMs: 4000,
    derivedApprovalId: approvalId,
  });
  expect(media.id).not.toBe(source.id);
});
it("discards an old workspace preparation and never carries its approval consent across generation change", async () => {
  let resolve!: (value: unknown) => void;
  api.request.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const approved = vi.fn(),
    view = render(
      <InstagramCopyReview
        creativeVersionId={creativeVersionId}
        source={source}
        onApproved={approved}
      />,
    );
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare new Instagram copy" }),
  );
  workspace.id = "workspace-two";
  workspace.actorId = "actor-two";
  workspace.generation = 2;
  view.rerender(
    <InstagramCopyReview
      creativeVersionId={creativeVersionId}
      source={source}
      onApproved={approved}
    />,
  );
  await act(async () => resolve({ state: "ready", media }));
  expect(api.request).toHaveBeenCalledTimes(1);
  expect(approved).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("New Instagram copy")).toBeNull();
  expect(
    (
      screen.getByRole("button", {
        name: "Prepare new Instagram copy",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
});
it("retries transport loss with its permanent original preparation key rather than minting a second copy identity", async () => {
  api.request
    .mockRejectedValueOnce(new Error("Transport unavailable"))
    .mockResolvedValueOnce({ state: "ready", media })
    .mockResolvedValueOnce(preview);
  render(
    <InstagramCopyReview
      creativeVersionId={creativeVersionId}
      source={source}
      onApproved={vi.fn()}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare new Instagram copy" }),
  );
  await screen.findByRole("alert");
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare new Instagram copy" }),
  );
  await screen.findByText(preview.caption);
  expect(
    new Headers(api.request.mock.calls[0]?.[1]?.headers).get("Idempotency-Key"),
  ).toBe(
    new Headers(api.request.mock.calls[1]?.[1]?.headers).get("Idempotency-Key"),
  );
});

it("starts another copy identity only after an explicit fresh action for the closed capacity response", async () => {
  api.request
    .mockRejectedValueOnce(
      new ApiError("STORAGE_CAPACITY", "Free storage first.", 409, {
        copyPreparation: "fresh_request_required",
      }),
    )
    .mockResolvedValueOnce({ state: "ready", media })
    .mockResolvedValueOnce(preview);
  render(
    <InstagramCopyReview
      creativeVersionId={creativeVersionId}
      source={source}
      onApproved={vi.fn()}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare new Instagram copy" }),
  );
  await screen.findByRole("alert");
  const oldKey = new Headers(api.request.mock.calls[0]?.[1]?.headers).get(
    "Idempotency-Key",
  );
  expect(api.request).toHaveBeenCalledTimes(1);
  expect(
    (
      screen.getByRole("button", {
        name: "Prepare new Instagram copy",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.click(
    screen.getByRole("button", { name: "Start fresh copy request" }),
  );
  expect(api.request).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare new Instagram copy" }),
  );
  await screen.findByText(preview.caption);
  expect(
    new Headers(api.request.mock.calls[1]?.[1]?.headers).get("Idempotency-Key"),
  ).not.toBe(oldKey);
  expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(
    false,
  );
});
it.each([
  new ApiError("STORAGE_CAPACITY", "Uncertain storage", 503, {
    copyPreparation: "fresh_request_required",
  }),
  new ApiError("STORAGE_CAPACITY", "Storage status unavailable", 409),
  new ApiError("UNAVAILABLE", "Unknown original request", 503),
])(
  "preserves the original key when the response is not the exact closed capacity signal %#",
  async (error) => {
    api.request.mockRejectedValueOnce(error).mockRejectedValueOnce(error);
    render(
      <InstagramCopyReview
        creativeVersionId={creativeVersionId}
        source={source}
        onApproved={vi.fn()}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Prepare new Instagram copy" }),
    );
    await screen.findByRole("alert");
    expect(
      screen.queryByRole("button", { name: "Start fresh copy request" }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Prepare new Instagram copy" }),
    );
    await waitFor(() => expect(api.request).toHaveBeenCalledTimes(2));
    expect(
      new Headers(api.request.mock.calls[0]?.[1]?.headers).get(
        "Idempotency-Key",
      ),
    ).toBe(
      new Headers(api.request.mock.calls[1]?.[1]?.headers).get(
        "Idempotency-Key",
      ),
    );
  },
);

it("requires explicit current-preview recovery and new consent/key after a definite stale annotation rejection", async () => {
  const nextPreview = {
    ...preview,
    annotationHeadVersion: 5,
    sourceVersion: "b".repeat(64),
    caption: "Changed approved annotation #existing",
  };
  api.request
    .mockResolvedValueOnce({ state: "ready", media })
    .mockResolvedValueOnce(preview)
    .mockRejectedValueOnce(
      new ApiError("CONFLICT", "View the changed copy again.", 409, {
        copyApproval: "fresh_review_required",
      }),
    )
    .mockResolvedValueOnce(nextPreview)
    .mockResolvedValueOnce({ approvalId });
  const approved = vi.fn();
  render(
    <InstagramCopyReview
      creativeVersionId={creativeVersionId}
      source={source}
      onApproved={approved}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare new Instagram copy" }),
  );
  await screen.findByText(preview.caption);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(
    screen.getByRole("button", { name: "Approve and select new copy" }),
  );
  await screen.findByRole("button", { name: "Review current copy again" });
  expect(approved).not.toHaveBeenCalled();
  expect(
    (
      screen.getByRole("button", {
        name: "Approve and select new copy",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  const originalKey = new Headers(api.request.mock.calls[2]?.[1]?.headers).get(
    "Idempotency-Key",
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Review current copy again" }),
  );
  await screen.findByText(nextPreview.caption);
  expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(
    false,
  );
  expect(api.request).toHaveBeenCalledTimes(4);
  fireEvent.click(
    screen.getByRole("button", { name: "Approve and select new copy" }),
  );
  expect(api.request).toHaveBeenCalledTimes(4);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(
    screen.getByRole("button", { name: "Approve and select new copy" }),
  );
  await waitFor(() => expect(approved).toHaveBeenCalledOnce());
  expect(
    new Headers(api.request.mock.calls[4]?.[1]?.headers).get("Idempotency-Key"),
  ).not.toBe(originalKey);
  expect(
    JSON.parse(String(api.request.mock.calls[4]?.[1]?.body)),
  ).toMatchObject({
    expectedAnnotationHeadVersion: 5,
    expectedSourceVersion: "b".repeat(64),
  });
});
it.each([
  new ApiError(
    "PROVIDER_UNAVAILABLE",
    "Original approval outcome unknown",
    503,
  ),
  new ApiError("CONFLICT", "Original key belongs to another body", 409),
])(
  "locks the preview and retries the exact original approval body/key after ambiguous or mismatched results %#",
  async (error) => {
    api.request
      .mockResolvedValueOnce({ state: "ready", media })
      .mockResolvedValueOnce(preview)
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce({ approvalId });
    const approved = vi.fn();
    render(
      <InstagramCopyReview
        creativeVersionId={creativeVersionId}
        source={source}
        onApproved={approved}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Prepare new Instagram copy" }),
    );
    await screen.findByText(preview.caption);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(
      screen.getByRole("button", { name: "Approve and select new copy" }),
    );
    await screen.findByRole("alert");
    expect(
      screen.queryByRole("button", { name: "Review current copy again" }),
    ).toBeNull();
    const prepare = screen.getByRole("button", {
      name: "Prepare new Instagram copy",
    }) as HTMLButtonElement;
    expect(prepare.disabled).toBe(true);
    fireEvent.click(prepare);
    expect(api.request).toHaveBeenCalledTimes(3);
    fireEvent.click(
      screen.getByRole("button", { name: "Approve and select new copy" }),
    );
    await waitFor(() => expect(approved).toHaveBeenCalledOnce());
    expect(api.request.mock.calls[3]?.[0]).toBe(api.request.mock.calls[2]?.[0]);
    expect(api.request.mock.calls[3]?.[1]?.body).toBe(
      api.request.mock.calls[2]?.[1]?.body,
    );
    expect(
      new Headers(api.request.mock.calls[3]?.[1]?.headers).get(
        "Idempotency-Key",
      ),
    ).toBe(
      new Headers(api.request.mock.calls[2]?.[1]?.headers).get(
        "Idempotency-Key",
      ),
    );
  },
);

it("quarantines an unmounted approval response and preserves the original request on same-scope remount", async () => {
  let resolve!: (value: unknown) => void;
  api.request
    .mockResolvedValueOnce({ state: "ready", media })
    .mockResolvedValueOnce(preview)
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    )
    .mockResolvedValueOnce({ approvalId });
  const identity = createInstagramCopyRequestIdentity(),
    oldApproved = vi.fn(),
    newApproved = vi.fn();
  const old = render(
    <InstagramCopyReview
      creativeVersionId={creativeVersionId}
      source={source}
      requestIdentity={identity}
      onApproved={oldApproved}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare new Instagram copy" }),
  );
  await screen.findByText(preview.caption);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(
    screen.getByRole("button", { name: "Approve and select new copy" }),
  );
  await waitFor(() => expect(api.request).toHaveBeenCalledTimes(3));
  old.unmount();
  render(
    <InstagramCopyReview
      creativeVersionId={creativeVersionId}
      source={source}
      requestIdentity={identity}
      onApproved={newApproved}
    />,
  );
  expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(
    false,
  );
  await act(async () => resolve({ approvalId }));
  expect(oldApproved).not.toHaveBeenCalled();
  expect(newApproved).not.toHaveBeenCalled();
  expect(api.request).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(
    screen.getByRole("button", { name: "Approve and select new copy" }),
  );
  await waitFor(() => expect(newApproved).toHaveBeenCalledOnce());
  expect(api.request.mock.calls[3]?.[1]?.body).toBe(
    api.request.mock.calls[2]?.[1]?.body,
  );
  expect(
    new Headers(api.request.mock.calls[3]?.[1]?.headers).get("Idempotency-Key"),
  ).toBe(
    new Headers(api.request.mock.calls[2]?.[1]?.headers).get("Idempotency-Key"),
  );
});

it("invalidates pending A preparation across A-B-A transitions without reviving callbacks or stranding busy", async () => {
  let resolve!: (value: unknown) => void;
  api.request
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    )
    .mockResolvedValueOnce({ state: "ready", media })
    .mockResolvedValueOnce(preview);
  const a = createInstagramCopyRequestIdentity(),
    b = createInstagramCopyRequestIdentity(),
    approved = vi.fn(),
    other = { ...source, id: "10000000-0000-4000-8000-000000000002" };
  const view = render(
    <InstagramCopyReview
      creativeVersionId={creativeVersionId}
      source={source}
      requestIdentity={a}
      onApproved={approved}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare new Instagram copy" }),
  );
  const key = new Headers(api.request.mock.calls[0]?.[1]?.headers).get(
    "Idempotency-Key",
  );
  view.rerender(
    <InstagramCopyReview
      creativeVersionId={creativeVersionId}
      source={other}
      requestIdentity={b}
      onApproved={approved}
    />,
  );
  view.rerender(
    <InstagramCopyReview
      creativeVersionId={creativeVersionId}
      source={source}
      requestIdentity={a}
      onApproved={approved}
    />,
  );
  expect(
    (
      screen.getByRole("button", {
        name: "Prepare new Instagram copy",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
  await act(async () => resolve({ state: "ready", media }));
  expect(api.request).toHaveBeenCalledTimes(1);
  expect(screen.queryByLabelText("New Instagram copy")).toBeNull();
  expect(approved).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare new Instagram copy" }),
  );
  await screen.findByText(preview.caption);
  expect(
    new Headers(api.request.mock.calls[1]?.[1]?.headers).get("Idempotency-Key"),
  ).toBe(key);
  expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(
    false,
  );
});
it("retains A approval intent but clears busy and consent across A-B-A, rejecting the old completion", async () => {
  let resolve!: (value: unknown) => void;
  api.request
    .mockResolvedValueOnce({ state: "ready", media })
    .mockResolvedValueOnce(preview)
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    )
    .mockResolvedValueOnce({ approvalId });
  const a = createInstagramCopyRequestIdentity(),
    b = createInstagramCopyRequestIdentity(),
    approved = vi.fn(),
    other = { ...source, id: "10000000-0000-4000-8000-000000000002" };
  const view = render(
    <InstagramCopyReview
      creativeVersionId={creativeVersionId}
      source={source}
      requestIdentity={a}
      onApproved={approved}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare new Instagram copy" }),
  );
  await screen.findByText(preview.caption);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(
    screen.getByRole("button", { name: "Approve and select new copy" }),
  );
  await waitFor(() => expect(api.request).toHaveBeenCalledTimes(3));
  view.rerender(
    <InstagramCopyReview
      creativeVersionId={creativeVersionId}
      source={other}
      requestIdentity={b}
      onApproved={approved}
    />,
  );
  view.rerender(
    <InstagramCopyReview
      creativeVersionId={creativeVersionId}
      source={source}
      requestIdentity={a}
      onApproved={approved}
    />,
  );
  expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(
    false,
  );
  expect(
    (
      screen.getByRole("button", {
        name: "Approve and select new copy",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  await act(async () => resolve({ approvalId }));
  expect(approved).not.toHaveBeenCalled();
  expect(api.request).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(
    screen.getByRole("button", { name: "Approve and select new copy" }),
  );
  await waitFor(() => expect(approved).toHaveBeenCalledOnce());
  expect(api.request.mock.calls[3]?.[1]?.body).toBe(
    api.request.mock.calls[2]?.[1]?.body,
  );
  expect(
    new Headers(api.request.mock.calls[3]?.[1]?.headers).get("Idempotency-Key"),
  ).toBe(
    new Headers(api.request.mock.calls[2]?.[1]?.headers).get("Idempotency-Key"),
  );
});

it("recognizes the pending preparation DTO without approval or a fresh request and retries its original key", async () => {
  api.request
    .mockResolvedValueOnce({
      state: "pending",
      preparationId: "60000000-0000-4000-8000-000000000001",
    })
    .mockResolvedValueOnce({ state: "ready", media })
    .mockResolvedValueOnce(preview);
  const approved = vi.fn();
  render(
    <InstagramCopyReview
      creativeVersionId={creativeVersionId}
      source={source}
      onApproved={approved}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare new Instagram copy" }),
  );
  expect((await screen.findByRole("alert")).textContent).toBe(
    "This original copy request is still pending. Retry the same request.",
  );
  expect(api.request).toHaveBeenCalledTimes(1);
  expect(approved).not.toHaveBeenCalled();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Start fresh copy request" }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare new Instagram copy" }),
  );
  await screen.findByText(preview.caption);
  expect(
    new Headers(api.request.mock.calls[1]?.[1]?.headers).get("Idempotency-Key"),
  ).toBe(
    new Headers(api.request.mock.calls[0]?.[1]?.headers).get("Idempotency-Key"),
  );
  expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(
    false,
  );
});
it("renders plain unverified preparation guidance and keeps the original key after a malformed DTO", async () => {
  api.request
    .mockResolvedValueOnce({ state: "ready", media: { id: "invalid" } })
    .mockResolvedValueOnce({ state: "ready", media })
    .mockResolvedValueOnce(preview);
  render(
    <InstagramCopyReview
      creativeVersionId={creativeVersionId}
      source={source}
      onApproved={vi.fn()}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare new Instagram copy" }),
  );
  expect((await screen.findByRole("alert")).textContent).toBe(
    "The copy response could not be verified. Retry the same preparation request.",
  );
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare new Instagram copy" }),
  );
  await screen.findByText(preview.caption);
  expect(
    new Headers(api.request.mock.calls[1]?.[1]?.headers).get("Idempotency-Key"),
  ).toBe(
    new Headers(api.request.mock.calls[0]?.[1]?.headers).get("Idempotency-Key"),
  );
});
it("rejects malformed preview details with plain guidance and no approval or new preparation identity", async () => {
  const approved = vi.fn();
  api.request
    .mockResolvedValueOnce({ state: "ready", media })
    .mockResolvedValueOnce({ caption: "missing current CAS" })
    .mockResolvedValueOnce({ state: "ready", media })
    .mockResolvedValueOnce(preview);
  render(
    <InstagramCopyReview
      creativeVersionId={creativeVersionId}
      source={source}
      onApproved={approved}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare new Instagram copy" }),
  );
  expect((await screen.findByRole("alert")).textContent).toBe(
    "The copy response could not be verified. Retry the same preparation request.",
  );
  expect(approved).not.toHaveBeenCalled();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(api.request).toHaveBeenCalledTimes(2);
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare new Instagram copy" }),
  );
  await screen.findByText(preview.caption);
  expect(
    new Headers(api.request.mock.calls[2]?.[1]?.headers).get("Idempotency-Key"),
  ).toBe(
    new Headers(api.request.mock.calls[0]?.[1]?.headers).get("Idempotency-Key"),
  );
});
it("does not accept malformed approval success or reset its exact unknown command body/key", async () => {
  const approved = vi.fn();
  api.request
    .mockResolvedValueOnce({ state: "ready", media })
    .mockResolvedValueOnce(preview)
    .mockResolvedValueOnce({ approvalId: "invalid" })
    .mockResolvedValueOnce({ approvalId });
  render(
    <InstagramCopyReview
      creativeVersionId={creativeVersionId}
      source={source}
      onApproved={approved}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare new Instagram copy" }),
  );
  await screen.findByText(preview.caption);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(
    screen.getByRole("button", { name: "Approve and select new copy" }),
  );
  expect((await screen.findByRole("alert")).textContent).toBe(
    "The approval response could not be verified. Retry the original approval request.",
  );
  expect(approved).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("button", { name: "Review current copy again" }),
  ).toBeNull();
  expect(
    (
      screen.getByRole("button", {
        name: "Prepare new Instagram copy",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.click(
    screen.getByRole("button", { name: "Approve and select new copy" }),
  );
  await waitFor(() => expect(approved).toHaveBeenCalledOnce());
  expect(api.request.mock.calls[3]?.[1]?.body).toBe(
    api.request.mock.calls[2]?.[1]?.body,
  );
  expect(
    new Headers(api.request.mock.calls[3]?.[1]?.headers).get("Idempotency-Key"),
  ).toBe(
    new Headers(api.request.mock.calls[2]?.[1]?.headers).get("Idempotency-Key"),
  );
});
