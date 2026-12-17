// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/client/api-fetch";
import { SavedAdDraftEditor } from "./saved-ad-draft-editor";

const api = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/lib/client/api-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/client/api-fetch")>()),
  useWorkspaceApi: () => api,
}));
const campaignId = "44444444-4444-4444-8444-444444444444",
  setId = "bbbbbbbb-4444-4444-8444-bbbbbbbbbbbb",
  adId = "dddddddd-4444-4444-8444-dddddddddddd",
  imageId = "cccccccc-4444-4444-8444-cccccccccccc";
const ad = () => ({
  id: adId,
  campaignId,
  adSetId: setId,
  name: "Saved ad",
  creativeReference: imageId,
  creativeVersion: "7",
  pageId: "preserve-page",
  message: "Original copy",
  destinationUrl: "https://example.invalid/original",
  archivedAt: null as string | null,
});
const row = () => ({
  id: campaignId,
  revision: 6,
  lifecycle: "draft",
  cancellationState: "none",
  adSets: [
    {
      id: setId,
      campaignId,
      name: "Saved set",
      targeting: { countries: ["AU", "NZ"] },
      placements: { automatic: false },
      startsAt: "2027-07-14T03:45:00.000Z",
      endsAt: "2027-07-19T05:30:00.000Z",
      archivedAt: null as string | null,
      ads: [ad()],
    },
  ],
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const click = async (name: string) => {
  await act(async () => fireEvent.click(screen.getByRole("button", { name })));
};
beforeEach(() => {
  api.request.mockReset();
});
afterEach(cleanup);
function setup() {
  let current = row();
  const read = vi.fn(async () => current),
    saved = vi.fn(async () => undefined),
    images = vi.fn();
  const props = {
    scopeKey: "actor:workspace:session:campaign",
    owner: true,
    disabled: false,
    campaign: current,
    adSetId: setId,
    targetId: adId,
    kind: "ad" as const,
    name: "Saved ad",
    archived: false,
    images: [] as { id: string; version: string }[],
    imagesLoading: false,
    onReloadImages: images,
    readCurrent: read,
    onSaved: saved,
  };
  api.request.mockImplementation(async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    current = {
      ...current,
      revision: body.expectedRevision + 1,
      adSets: [{ ...current.adSets[0], ads: [{ ...ad(), ...body.ad }] }],
    };
    return current.adSets[0].ads[0];
  });
  const view = render(<SavedAdDraftEditor {...props} />);
  return {
    view,
    props,
    read,
    saved,
    images,
    current: () => current,
    change: (next: typeof current) => {
      current = next;
    },
  };
}
describe("known saved hierarchy edit recovery", () => {
  it("keeps later edits while a submitted save and current read are held", async () => {
    const h = setup(),
      write = deferred<unknown>(),
      readback = deferred<ReturnType<typeof row>>();
    await click("Edit ad Saved ad");
    fireEvent.change(screen.getByLabelText("Saved ad message"), {
      target: { value: "Submitted copy" },
    });
    api.request.mockReturnValueOnce(write.promise);
    h.read.mockImplementationOnce(() => readback.promise);
    await click("Save ad changes");
    fireEvent.change(screen.getByLabelText("Saved ad message"), {
      target: { value: "Later private edit" },
    });
    expect(
      screen.getByRole("button", { name: "Cancel ad edits" }),
    ).toHaveProperty("disabled", true);
    expect(
      screen.getByRole("button", { name: "Reload current draft" }),
    ).toHaveProperty("disabled", true);
    await act(async () =>
      write.resolve({ ...ad(), message: "Submitted copy" }),
    );
    await act(async () =>
      readback.resolve({
        ...row(),
        revision: 7,
        adSets: [
          { ...row().adSets[0], ads: [{ ...ad(), message: "Submitted copy" }] },
        ],
      }),
    );
    expect(screen.getByLabelText("Saved ad message")).toHaveProperty(
      "value",
      "Later private edit",
    );
    expect(api.request).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("button", { name: "Save ad changes" }),
    ).toHaveProperty("disabled", true);
    await click("Keep staged edits and use this revision");
    await click("Save ad changes");
    expect(JSON.parse(api.request.mock.calls[1][1].body)).toMatchObject({
      expectedRevision: 7,
      ad: { message: "Later private edit" },
    });
  });
  it.each(["lost", "503", "408"])(
    "requires deliberate current review after %s without claiming original ownership",
    async (mode) => {
      const h = setup();
      await click("Edit ad Saved ad");
      fireEvent.change(screen.getByLabelText("Saved ad message"), {
        target: { value: "My staged copy" },
      });
      api.request.mockRejectedValueOnce(
        mode === "lost"
          ? Error("Reply lost")
          : new ApiError("INTERNAL_ERROR", "Reply uncertain", Number(mode)),
      );
      await click("Save ad changes");
      h.change({
        ...row(),
        revision: 7,
        adSets: [
          {
            ...row().adSets[0],
            ads: [
              {
                ...ad(),
                message: "Other current text",
                pageId: "current-page",
                destinationUrl: "https://example.invalid/current",
              },
            ],
          },
        ],
      });
      await click("Reload current draft");
      expect(api.request).toHaveBeenCalledTimes(1);
      expect(
        screen.getByText(/earlier save outcome is uncertain/),
      ).toBeTruthy();
      expect(
        screen.queryByText(
          "Save response received. Review current saved fields.",
        ),
      ).toBeNull();
      expect(screen.getByLabelText("Saved ad message")).toHaveProperty(
        "value",
        "My staged copy",
      );
      await click("Keep staged edits and use this revision");
      expect(screen.getByLabelText("Saved destination URL")).toHaveProperty(
        "value",
        "https://example.invalid/current",
      );
      await click("Save ad changes");
      expect(JSON.parse(api.request.mock.calls[1][1].body)).toMatchObject({
        expectedRevision: 7,
        ad: {
          message: "My staged copy",
          pageId: "current-page",
          destinationUrl: "https://example.invalid/current",
        },
      });
    },
  );
  it("retains an ACK through failed or older readback and never silently resubmits", async () => {
    const h = setup();
    await click("Edit ad Saved ad");
    h.read.mockRejectedValueOnce(Error("Unavailable"));
    await click("Save ad changes");
    expect(screen.getByText(/Current draft could not be read/)).toBeTruthy();
    h.read.mockResolvedValueOnce(row());
    await click("Reload current draft");
    expect(
      screen.queryByRole("button", {
        name: "Keep staged edits and use this revision",
      }),
    ).toBeNull();
    expect(api.request).toHaveBeenCalledTimes(1);
    await click("Reload current draft");
    expect(
      screen.getByRole("button", {
        name: "Keep staged edits and use this revision",
      }),
    ).toBeTruthy();
    expect(api.request).toHaveBeenCalledTimes(1);
  });
  it.each(["wrong id", "wrong parent", "wrong content", "empty"])(
    "keeps an unusable %s ACK uncertain",
    async (kind) => {
      const h = setup();
      await click("Edit ad Saved ad");
      api.request.mockResolvedValueOnce(
        kind === "wrong id"
          ? { ...ad(), id: imageId }
          : kind === "wrong parent"
            ? { ...ad(), adSetId: imageId }
            : kind === "wrong content"
              ? { ...ad(), message: "Unrelated" }
              : {},
      );
      await click("Save ad changes");
      expect(
        screen.getByText(/Save response could not be verified/),
      ).toBeTruthy();
      expect(
        screen.getByText(/earlier save outcome is uncertain/),
      ).toBeTruthy();
      expect(h.saved).not.toHaveBeenCalled();
      expect(h.read).toHaveBeenCalledTimes(1);
    },
  );
  it("keeps exact image version on validation and requires deliberate replacement", async () => {
    const h = setup();
    await click("Edit ad Saved ad");
    fireEvent.change(screen.getByLabelText("Saved ad message"), {
      target: { value: "Retained copy" },
    });
    api.request.mockRejectedValueOnce(
      new ApiError("VALIDATION_ERROR", "Saved image is unavailable", 400, {
        creativeReference: "Choose an available image",
      }),
    );
    await click("Save ad changes");
    expect(
      screen.getByText(/saved image is unavailable or changed/),
    ).toBeTruthy();
    await click("Refresh edit images");
    expect(h.images).toHaveBeenCalledOnce();
    h.view.rerender(
      <SavedAdDraftEditor
        {...h.props}
        images={[{ id: imageId, version: "8" }]}
      />,
    );
    expect(api.request).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Replacement saved ad image")).toHaveProperty(
      "value",
      "",
    );
    fireEvent.change(screen.getByLabelText("Replacement saved ad image"), {
      target: { value: JSON.stringify([imageId, "8"]) },
    });
    await click("Save ad changes");
    expect(JSON.parse(api.request.mock.calls[1][1].body)).toMatchObject({
      expectedRevision: 6,
      ad: {
        creativeReference: imageId,
        creativeVersion: "8",
        message: "Retained copy",
      },
    });
  });
  it("does not substitute a refreshed replacement version while staged", async () => {
    const h = setup();
    h.view.rerender(
      <SavedAdDraftEditor
        {...h.props}
        images={[{ id: imageId, version: "8" }]}
      />,
    );
    await click("Edit ad Saved ad");
    fireEvent.change(screen.getByLabelText("Replacement saved ad image"), {
      target: { value: JSON.stringify([imageId, "8"]) },
    });
    h.view.rerender(
      <SavedAdDraftEditor
        {...h.props}
        images={[{ id: imageId, version: "9" }]}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Save ad changes" }),
    ).toHaveProperty("disabled", true);
    expect(screen.getByText(/Selected image version changed/)).toBeTruthy();
    expect(api.request).not.toHaveBeenCalled();
  });
  it("rejects HTTP destination while preserving staged fields", async () => {
    setup();
    await click("Edit ad Saved ad");
    fireEvent.change(screen.getByLabelText("Saved destination URL"), {
      target: { value: "http://example.invalid/unsafe" },
    });
    await click("Save ad changes");
    expect(screen.getByText("Use an HTTPS destination URL.")).toBeTruthy();
    expect(api.request).not.toHaveBeenCalled();
  });
  it.each(["scope", "unmount"])(
    "discards a late accepted write after %s replacement",
    async (kind) => {
      const h = setup(),
        pending = deferred<unknown>();
      await click("Edit ad Saved ad");
      api.request.mockReturnValueOnce(pending.promise);
      await click("Save ad changes");
      if (kind === "unmount") h.view.unmount();
      else
        h.view.rerender(
          <SavedAdDraftEditor
            key="new"
            {...h.props}
            scopeKey="other scope"
            owner={false}
          />,
        );
      await act(async () => pending.resolve(ad()));
      expect(h.saved).not.toHaveBeenCalled();
      expect(screen.queryByLabelText("Saved ad message")).toBeNull();
      expect(h.read).toHaveBeenCalledTimes(1);
    },
  );
  it.each(["archived", "cancelled", "accepted"])(
    "cannot resume editing a current %s hierarchy",
    async (kind) => {
      const h = setup();
      await click("Edit ad Saved ad");
      h.change({
        ...row(),
        revision: 7,
        ...(kind === "cancelled"
          ? { cancellationState: "cancelled" }
          : kind === "accepted"
            ? { lifecycle: "accepted" }
            : {}),
        adSets: [
          {
            ...row().adSets[0],
            archivedAt: kind === "archived" ? "2026-01-01T00:00:00Z" : null,
          },
        ],
      });
      await click("Reload current draft");
      expect(
        screen.getByRole("button", {
          name: "Keep staged edits and use this revision",
        }),
      ).toHaveProperty("disabled", true);
      expect(api.request).not.toHaveBeenCalled();
    },
  );
  it("requires another read if the reviewed campaign revision is superseded", async () => {
    const h = setup();
    await click("Edit ad Saved ad");
    h.change({ ...row(), revision: 7 });
    await click("Reload current draft");
    h.view.rerender(
      <SavedAdDraftEditor
        {...h.props}
        campaign={{ ...h.props.campaign, revision: 8 }}
      />,
    );
    expect(
      screen.getByRole("button", {
        name: "Keep staged edits and use this revision",
      }),
    ).toHaveProperty("disabled", true);
    expect(api.request).not.toHaveBeenCalled();
  });
  it("retains a newer authoritative read floor before any write", async () => {
    const h = setup();
    await click("Edit ad Saved ad");
    h.change({ ...row(), revision: 7 });
    await click("Reload current draft");
    h.read.mockResolvedValueOnce(row());
    await click("Reload current draft");
    expect(
      screen.queryByRole("button", {
        name: "Keep staged edits and use this revision",
      }),
    ).toBeNull();
    expect(api.request).not.toHaveBeenCalled();
  });
});
