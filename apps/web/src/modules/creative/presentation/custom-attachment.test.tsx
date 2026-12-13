// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/client/api-fetch";
import { CustomAttachment } from "./custom-attachment";

const h = vi.hoisted(() => ({
  auth: { sessionId: "session-a", isLoaded: true, isSignedIn: true },
  workspace: {
    status: "ready",
    id: "workspace-a",
    actorId: "actor-a",
    generation: 1,
  },
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => h.auth }));
vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspace: () => h.workspace,
  workspaceScopeKey: (w: typeof h.workspace) =>
    JSON.stringify([w.status, w.id, w.actorId, w.generation]),
}));
const proof = {
  id: "attachment-a",
  protocol: "creative_custom_attachment_v1",
  creativeId: "creative-a",
  variantId: "variant-a",
  source: {
    assetId: "asset-a",
    version: 2,
    kind: "image",
    mime: "image/png",
    bytes: 100,
    width: 20,
    height: 20,
    durationMs: null,
  },
  attachedAt: "2026-12-13T00:00:00Z",
  distributionEligible: false,
};
function props(request: ReturnType<typeof vi.fn>) {
  return {
    api: { request, isCurrent: () => true } as never,
    creativeId: "creative-a",
    variantId: "variant-a",
    expectedCreativeVersion: 3,
    expectedVariantVersion: 2,
    input: {
      formatKey: "custom",
      modeKey: "image",
      media: [{ assetId: "asset-a", version: 2 }],
    },
    onAttachedChange: vi.fn(),
  };
}
const missing = () => new ApiError("NOT_FOUND", "Not found.", 404);
beforeEach(() => {
  h.auth = { sessionId: "session-a", isLoaded: true, isSignedIn: true };
  h.workspace = {
    status: "ready",
    id: "workspace-a",
    actorId: "actor-a",
    generation: 1,
  };
});
afterEach(cleanup);
it("requires explicit rights before one no-AI attachment with exact saved CAS versions", async () => {
  const request = vi.fn(async (_path, init) => {
    if (init?.method === "POST") return { customAttachment: proof };
    throw missing();
  });
  const p = props(request);
  render(<CustomAttachment {...p} />);
  const attach = await screen.findByRole("button", {
    name: "Attach source without AI",
  });
  expect((attach as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(attach);
  expect(request.mock.calls).toHaveLength(1);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(attach);
  await screen.findByText("Source attached locally");
  const command = request.mock.calls.find(([, i]) => i?.method === "POST");
  expect(command?.[0]).toBe(
    "/api/creative/creatives/creative-a/variants/variant-a/custom-attachment?workspaceId=workspace-a",
  );
  expect(JSON.parse(command?.[1]?.body ?? "null")).toMatchObject({
    expectedCreativeVersion: 3,
    expectedVariantVersion: 2,
    rightsAcknowledged: true,
  });
  expect(p.onAttachedChange).toHaveBeenCalledWith(true);
  expect(
    request.mock.calls.every(
      ([path]) => !path.includes("generation") && !path.includes("publishing"),
    ),
  ).toBe(true);
});
it("retries an uncertain response with exactly the same command body and request key", async () => {
  let writes = 0;
  const request = vi.fn(async (_path, init) => {
    if (!init?.method) throw missing();
    if (++writes === 1) throw Error("Connection lost");
    return { customAttachment: proof };
  });
  render(<CustomAttachment {...props(request)} />);
  await screen.findByRole("button", { name: "Attach source without AI" });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(
    screen.getByRole("button", { name: "Attach source without AI" }),
  );
  await screen.findByText("Connection lost");
  fireEvent.click(
    screen.getByRole("button", { name: "Retry exact attachment" }),
  );
  await screen.findByText("Source attached locally");
  const calls = request.mock.calls.filter(([, i]) => i?.method === "POST");
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(calls[0]);
});
it("restores only an authorized matching stored proof on reload without another mutation", async () => {
  const request = vi.fn().mockResolvedValue({ customAttachment: proof });
  const p = props(request);
  render(<CustomAttachment {...p} />);
  await screen.findByText("Source attached locally");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.getByText(/not eligible for publishing/)).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(1);
  expect(p.onAttachedChange).toHaveBeenCalledWith(true);
});
it("does not treat unavailable direct-source readiness as an unattached success", async () => {
  const request = vi
    .fn()
    .mockRejectedValue(
      new ApiError(
        "PROVIDER_UNAVAILABLE",
        "Direct source readiness unavailable.",
        503,
      ),
    );
  render(<CustomAttachment {...props(request)} />);
  await screen.findByText("Direct source readiness unavailable.");
  expect(
    screen.queryByRole("button", { name: "Attach source without AI" }),
  ).toBeNull();
  expect(screen.queryByText("Source attached locally")).toBeNull();
});
it("rejects mismatched stored source proof", async () => {
  const request = vi.fn().mockResolvedValue({
    customAttachment: { ...proof, source: { ...proof.source, version: 9 } },
  });
  const p = props(request);
  render(<CustomAttachment {...p} />);
  await screen.findByText(
    "The saved attachment does not match this Custom source.",
  );
  expect(p.onAttachedChange).not.toHaveBeenCalledWith(true);
});
it("clears rights and ignores delayed proof after a variant or session switch", async () => {
  let resolve!: (v: unknown) => void;
  const request = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    )
    .mockRejectedValue(missing());
  const p = props(request);
  const view = render(<CustomAttachment {...p} />);
  view.rerender(<CustomAttachment {...p} variantId="variant-b" />);
  await screen.findByRole("checkbox");
  await act(async () => resolve({ customAttachment: proof }));
  expect(screen.queryByText("Source attached locally")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox"));
  h.auth = { ...h.auth, sessionId: "session-b" };
  view.rerender(<CustomAttachment {...p} variantId="variant-b" />);
  const checkbox = await screen.findByRole("checkbox");
  expect((checkbox as HTMLInputElement).checked).toBe(false);
});
it("retains the exact command when real attachment readiness returns unavailable", async () => {
  const request = vi.fn(async (_path, init) => {
    if (init?.method === "POST")
      throw new ApiError(
        "PROVIDER_UNAVAILABLE",
        "Attachment readiness is unavailable.",
        503,
      );
    throw missing();
  });
  render(<CustomAttachment {...props(request)} />);
  await screen.findByRole("checkbox");
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(
    screen.getByRole("button", { name: "Attach source without AI" }),
  );
  await screen.findByText("Attachment readiness is unavailable.");
  expect(screen.queryByText("Source attached locally")).toBeNull();
  expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(
    true,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Retry exact attachment" }),
  );
  await screen.findByRole("button", { name: "Retry exact attachment" });
  const writes = request.mock.calls.filter(
    ([, init]) => init?.method === "POST",
  );
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
});
it("does not dispatch from a stale workspace callback even before rerender", async () => {
  const request = vi.fn().mockRejectedValue(missing());
  let current = true;
  const p = props(request);
  p.api = { request, isCurrent: () => current } as never;
  render(<CustomAttachment {...p} />);
  await screen.findByRole("checkbox");
  fireEvent.click(screen.getByRole("checkbox"));
  current = false;
  fireEvent.click(
    screen.getByRole("button", { name: "Attach source without AI" }),
  );
  expect(request.mock.calls.some(([, init]) => init?.method === "POST")).toBe(
    false,
  );
});
it("projects only persisted Custom attachment markers and leaves other variant payloads unchanged", async () => {
  const { createPostgresCreativeRepository } = await import(
    "../infrastructure/postgres-creative-repository"
  );
  const repository = createPostgresCreativeRepository();
  const marker = "22222222-2222-4222-8222-222222222222";
  const stored = {
    id: "variant-a",
    creative_id: "creative-a",
    parent_variant_id: null,
    lifecycle: "ready",
    draft_input: { formatKey: "custom" },
    draft_input_hash: "hash",
    script_revision_id: null,
    created_at: "2026-12-13T00:00:00Z",
    version: 2,
    submitted_input: null,
    input_hash: null,
    script_id: null,
    annotation_id: null,
    job_id: null,
  };
  async function project(format: string, manifest: unknown) {
    const unsafe = vi
      .fn()
      .mockResolvedValueOnce([{ id: "creative-a", format_key: format }])
      .mockResolvedValueOnce([{ ...stored, result_manifest: manifest }]);
    return repository.listVariants(
      { unsafe } as never,
      { workspaceId: "workspace-a" } as never,
      "creative-a",
    );
  }
  const legacy = await project("image", null);
  const noncustom = await project("image", {
    kind: "custom_attachment",
    attachmentId: marker,
  });
  expect(noncustom).toEqual(legacy);
  expect(noncustom?.[0]).not.toHaveProperty("customAttachmentId");
  const attached = await project("custom", {
    kind: "custom_attachment",
    attachmentId: marker,
  });
  expect(attached?.[0]).toHaveProperty("customAttachmentId", marker);
  const unsupported = await project("custom", {
    kind: "provider_output",
    attachmentId: marker,
  });
  expect(unsupported?.[0]).not.toHaveProperty("customAttachmentId");
});
