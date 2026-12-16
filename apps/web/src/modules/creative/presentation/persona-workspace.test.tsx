// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Persona } from "../application/persona-service";
import { PersonaWorkspace } from "./persona-workspace";

const h = vi.hoisted(() => {
  const request = vi.fn();
  const freshness = { value: true };
  return {
    request,
    api: { request, isCurrent: (): boolean => freshness.value },
    get fresh() {
      return freshness.value;
    },
    set fresh(value: boolean) {
      freshness.value = value;
    },
    upload: vi.fn(),
    onFiles: null as null | ((files: File[]) => void),
    loads: new Map<string, () => void>(),
    workspace: {
      status: "ready",
      id: "workspace-a",
      actorId: "actor-a",
      generation: 1,
    },
    auth: { isLoaded: true, isSignedIn: true, sessionId: "session-a" },
  };
});
vi.mock("@clerk/nextjs", () => ({ useAuth: () => h.auth }));
vi.mock("../client/workspace-client", () => ({
  useWorkspace: () => h.workspace,
  useWorkspaceApi: () => h.api,
  workspaceScopeKey: (value: typeof h.workspace) => JSON.stringify(value),
  uploadCreativeMedia: h.upload,
}));
vi.mock("@/components/fastlane/app", () => ({
  UploadArea: ({ onFiles }: { onFiles: (files: File[]) => void }) => {
    h.onFiles = onFiles;
    return (
      <button
        type="button"
        onClick={() =>
          onFiles([new File(["image"], "base.png", { type: "image/png" })])
        }
      >
        Upload fixture base
      </button>
    );
  },
}));
vi.mock("next/image", () => ({
  default: ({
    unoptimized: _unoptimized,
    onLoad,
    ...props
  }: ComponentProps<"img"> & { unoptimized?: boolean }) => {
    h.loads.set(String(props.src), () => onLoad?.({} as never));
    // biome-ignore lint/performance/noImgElement: controlled next/image lifecycle fixture
    return <img {...props} onLoad={onLoad} alt={props.alt ?? ""} />;
  },
}));

let persona: Persona;
let archived: boolean;
const image = {
  id: "image-a",
  version: 4,
  status: "ready",
  mediaType: "image",
  mimeType: "image/png",
  bytes: 100,
};
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
beforeEach(() => {
  h.workspace = {
    status: "ready",
    id: "workspace-a",
    actorId: "actor-a",
    generation: 1,
  };
  h.auth = { isLoaded: true, isSignedIn: true, sessionId: "session-a" };
  h.fresh = true;
  archived = false;
  h.loads.clear();
  h.upload.mockReset();
  h.request.mockReset();
  persona = {
    id: "persona-a",
    name: "Maya",
    attributes: { age: 28, gender: "Woman", details: "Saved profile" },
    version: 2,
    baseMediaId: null,
    baseMediaVersion: null,
    baseReviewedAt: null,
    trainingStatus: "draft",
  };
  h.request.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path.includes("/personas?"))
      return { personas: archived ? [] : [clone(persona)], nextCursor: null };
    if (path.includes("/media?"))
      return {
        media: [image, { ...image, id: "video", mediaType: "video" }],
        nextCursor: null,
      };
    if (path.endsWith("/personas") && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      persona = { ...persona, ...body, id: "created-persona", version: 1 };
      return { persona: clone(persona) };
    }
    if (path.endsWith(`/personas/${persona.id}`)) {
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        expect(body.expectedVersion).toBe(persona.version);
        persona = {
          ...persona,
          name: body.name,
          attributes: body.attributes,
          baseReviewedAt: null,
          version: persona.version + 1,
        };
      }
      if (init?.method === "DELETE") {
        expect(JSON.parse(String(init.body)).expectedVersion).toBe(
          persona.version,
        );
        archived = true;
        return { archived: true };
      }
      return { persona: clone(persona) };
    }
    if (path.endsWith(`/personas/${persona.id}/base-review`)) {
      const body = JSON.parse(String(init?.body));
      expect(body.expectedVersion).toBe(persona.version);
      persona = {
        ...persona,
        version: persona.version + 1,
        baseMediaId: body.mediaId,
        baseMediaVersion: body.mediaVersion,
        baseReviewedAt: "2026-12-16T00:00:00Z",
      };
      return { persona: clone(persona) };
    }
    throw Error(path);
  });
});
afterEach(cleanup);
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const writes = () => h.request.mock.calls.filter(([, init]) => init?.method);
async function open() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Open persona Maya" }),
  );
  await screen.findByLabelText("Persona name");
}
it("edits the exact saved profile, reviews a selected private base separately, and reloads its proof", async () => {
  render(<PersonaWorkspace notify={vi.fn()} />);
  await open();
  fireEvent.change(screen.getByLabelText("Persona name"), {
    target: { value: "Maya revised" },
  });
  click("Save profile changes");
  await screen.findByText(/Saved version 3/);
  expect(writes()).toHaveLength(1);
  fireEvent.click(await screen.findByLabelText("Image image-a · version 4"));
  expect(
    screen.queryByRole("button", { name: "Confirm base image" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "Review selected base image" }),
  ).toHaveProperty("disabled", true);
  const preview = screen.getByAltText("Selected persona base");
  expect(preview.getAttribute("src")).toBe(
    "/api/workspaces/workspace-a/creative/media/image-a/preview?version=4",
  );
  fireEvent.load(preview);
  click("Review selected base image");
  expect(writes()).toHaveLength(1);
  click("Confirm base image");
  await screen.findByText(/Saved version 4 · Base reviewed/);
  expect(JSON.parse(writes()[1][1].body)).toEqual({
    expectedVersion: 3,
    mediaId: "image-a",
    mediaVersion: 4,
  });
  click("Reload saved persona");
  await screen.findByText(/Saved version 4 · Base reviewed/);
  expect(
    h.request.mock.calls.some(([path]) => /quotes|jobs|training/.test(path)),
  ).toBe(false);
});
it("keeps a created profile and retries an uncertain creation with identical key and bytes", async () => {
  const normal = h.request.getMockImplementation();
  let first = true;
  h.request.mockImplementation((path, init) => {
    if (path.endsWith("/personas") && init?.method === "POST" && first) {
      first = false;
      return Promise.reject(Error("Creation response unknown"));
    }
    return normal?.(path, init);
  });
  render(<PersonaWorkspace notify={vi.fn()} />);
  click("New influencer");
  fireEvent.change(screen.getByLabelText("Persona name"), {
    target: { value: "New profile" },
  });
  click("Save persona profile");
  await screen.findByText("Creation response unknown");
  expect(screen.getByLabelText("Persona name")).toHaveProperty(
    "disabled",
    true,
  );
  click("Retry exact profile creation");
  await screen.findByText(/Saved version 1/);
  expect(writes()[0]).toEqual(writes()[1]);
  expect(writes()[1][1].headers["Idempotency-Key"]).toMatch(/^[a-f0-9-]{36}$/);
  expect(writes().some(([path]) => path.endsWith("/base-review"))).toBe(false);
});
it("requires archive confirmation and reloads the active list", async () => {
  render(<PersonaWorkspace notify={vi.fn()} />);
  await open();
  click("Archive persona");
  expect(writes()).toHaveLength(0);
  click("Keep persona");
  expect(writes()).toHaveLength(0);
  click("Archive persona");
  click("Confirm archive persona");
  await screen.findByText("No saved personas");
  expect(writes()).toHaveLength(1);
  expect(writes()[0][1].method).toBe("DELETE");
});
it("blocks stale edits until an explicit read restores the authoritative version", async () => {
  const normal = h.request.getMockImplementation();
  let conflict = true;
  h.request.mockImplementation((path, init) => {
    if (init?.method === "PATCH" && conflict) {
      conflict = false;
      persona = { ...persona, name: "Other editor", version: 5 };
      return Promise.reject(
        Object.assign(Error("Persona changed"), { status: 409 }),
      );
    }
    return normal?.(path, init);
  });
  render(<PersonaWorkspace notify={vi.fn()} />);
  await open();
  fireEvent.change(screen.getByLabelText("Persona name"), {
    target: { value: "My change" },
  });
  click("Save profile changes");
  await screen.findByText("Persona changed");
  expect(
    screen.getByRole("button", { name: "Save profile changes" }),
  ).toHaveProperty("disabled", true);
  click("Reload saved persona");
  await screen.findByDisplayValue("Other editor");
  fireEvent.change(screen.getByLabelText("Persona name"), {
    target: { value: "Current change" },
  });
  click("Save profile changes");
  await screen.findByText(/Saved version 6/);
  expect(JSON.parse(writes()[1][1].body).expectedVersion).toBe(5);
});
it("uploads one verified image without automatically reviewing it", async () => {
  let finish!: (value: unknown) => void;
  h.upload.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(<PersonaWorkspace notify={vi.fn()} />);
  await open();
  const upload = h.onFiles;
  if (!upload) throw Error("Missing uploader");
  act(() => {
    upload([new File(["image"], "base.png")]);
    upload([new File(["image"], "base.png")]);
  });
  expect(h.upload).toHaveBeenCalledTimes(1);
  await act(async () => finish({ ...image, id: "uploaded", version: 7 }));
  expect(screen.getByText("Selected image uploaded · version 7")).toBeTruthy();
  expect(writes()).toHaveLength(0);
  fireEvent.load(screen.getByAltText("Selected persona base"));
  click("Review selected base image");
  click("Confirm base image");
  await screen.findByText(/Saved version 3 · Base reviewed/);
  expect(JSON.parse(writes()[0][1].body).mediaVersion).toBe(7);
});
it("does not accept a late preview success for a different image", async () => {
  const normal = h.request.getMockImplementation();
  h.request.mockImplementation((path, init) =>
    path.includes("/media?")
      ? Promise.resolve({
          media: [image, { ...image, id: "other-image", version: 8 }],
        })
      : normal?.(path, init),
  );
  render(<PersonaWorkspace notify={vi.fn()} />);
  await open();
  fireEvent.click(await screen.findByLabelText("Image image-a · version 4"));
  const oldLoad = h.loads.get(
    screen.getByAltText("Selected persona base").getAttribute("src") ?? "",
  );
  fireEvent.click(screen.getByLabelText("Image other-image · version 8"));
  act(() => oldLoad?.());
  expect(
    screen.getByRole("button", { name: "Review selected base image" }),
  ).toHaveProperty("disabled", true);
});
it.each(["workspace", "actor", "generation", "session"])(
  "ignores private detail completion after %s replacement",
  async (scope) => {
    const normal = h.request.getMockImplementation();
    let finish!: (value: unknown) => void;
    h.request.mockImplementation((path, init) =>
      path.endsWith("/personas/persona-a")
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : normal?.(path, init),
    );
    const notify = vi.fn();
    const view = render(<PersonaWorkspace notify={notify} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Open persona Maya" }),
    );
    await waitFor(() => expect(finish).toBeTruthy());
    if (scope === "session") h.auth = { ...h.auth, sessionId: "replacement" };
    else
      h.workspace = {
        ...h.workspace,
        ...(scope === "workspace"
          ? { id: "workspace-b" }
          : scope === "actor"
            ? { actorId: "actor-b" }
            : { generation: 2 }),
      };
    view.rerender(<PersonaWorkspace notify={notify} />);
    await act(async () =>
      finish({
        persona: {
          ...persona,
          attributes: { ...persona.attributes, details: "Old private data" },
        },
      }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Old private data")).toBeNull();
    expect(notify).not.toHaveBeenCalled();
  },
);
it("works under Strict Mode without stranding initial list reads", async () => {
  render(
    <StrictMode>
      <PersonaWorkspace notify={vi.fn()} />
    </StrictMode>,
  );
  expect(
    await screen.findByRole("button", { name: "Open persona Maya" }),
  ).toBeTruthy();
});

it("pages personas and images with visible retry while preserving the exact selected image", async () => {
  const normal = h.request.getMockImplementation();
  let failed = false;
  h.request.mockImplementation((path, init) => {
    if (path.includes("/personas?"))
      return Promise.resolve(
        path.includes("cursor=")
          ? {
              personas: [
                { ...persona, id: "persona-b", name: "Second persona" },
              ],
              nextCursor: null,
            }
          : { personas: [persona], nextCursor: "persona-page-2" },
      );
    if (path.includes("/media?")) {
      if (!path.includes("cursor="))
        return Promise.resolve({ media: [image], nextCursor: "image-page-2" });
      if (!failed) {
        failed = true;
        return Promise.reject(Error("Image page unavailable"));
      }
      return Promise.resolve({
        media: [{ ...image, id: "image-b", version: 9 }],
        nextCursor: null,
      });
    }
    return normal?.(path, init);
  });
  render(<PersonaWorkspace notify={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Load more personas" }),
  );
  await screen.findByRole("button", { name: "Open persona Second persona" });
  await open();
  fireEvent.click(await screen.findByLabelText("Image image-a · version 4"));
  fireEvent.load(screen.getByAltText("Selected persona base"));
  click("Load more images");
  await screen.findByText("Image page unavailable");
  expect(
    screen
      .getByRole("dialog")
      .contains(screen.getByText("Image page unavailable")),
  ).toBe(true);
  click("Retry images");
  await screen.findByLabelText("Image image-b · version 9");
  expect(screen.getByLabelText("Image image-a · version 4")).toHaveProperty(
    "checked",
    true,
  );
  click("Review selected base image");
  click("Confirm base image");
  await screen.findByText(/Saved version 3 · Base reviewed/);
  expect(JSON.parse(writes()[0][1].body)).toEqual({
    expectedVersion: 2,
    mediaId: "image-a",
    mediaVersion: 4,
  });
});
it("keeps review unavailable when the exact private preview fails", async () => {
  render(<PersonaWorkspace notify={vi.fn()} />);
  await open();
  fireEvent.click(await screen.findByLabelText("Image image-a · version 4"));
  fireEvent.error(screen.getByAltText("Selected persona base"));
  expect(
    screen.getByRole("button", { name: "Review selected base image" }),
  ).toHaveProperty("disabled", true);
  expect(
    screen.getByText(
      "Private image preview unavailable. Base review is disabled.",
    ),
  ).toBeTruthy();
  click("Retry image preview");
  fireEvent.load(screen.getByAltText("Selected persona base"));
  expect(
    screen.getByRole("button", { name: "Review selected base image" }),
  ).toHaveProperty("disabled", false);
  expect(writes()).toHaveLength(0);
});
it("fences a late mutation and its notification when membership access becomes stale", async () => {
  const normal = h.request.getMockImplementation();
  let finish!: (value: unknown) => void;
  h.request.mockImplementation((path, init) =>
    init?.method === "PATCH"
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : normal?.(path, init),
  );
  const notify = vi.fn();
  render(<PersonaWorkspace notify={notify} />);
  await open();
  fireEvent.change(screen.getByLabelText("Persona name"), {
    target: { value: "Local change" },
  });
  click("Save profile changes");
  h.fresh = false;
  await act(async () =>
    finish({ persona: { ...persona, name: "Late saved result", version: 3 } }),
  );
  expect(screen.queryByText(/Saved version 3/)).toBeNull();
  expect(notify).not.toHaveBeenCalled();
});
it.each(["quoted", "training", "ready"] as const)(
  "does not mutate a persona with %s training history",
  async (status) => {
    persona = { ...persona, trainingStatus: status };
    render(<PersonaWorkspace notify={vi.fn()} />);
    await open();
    expect(screen.getByLabelText("Persona name")).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      screen.getByRole("button", { name: "Archive persona" }),
    ).toHaveProperty("disabled", true);
    expect(screen.getByText(/This persona has training history/)).toBeTruthy();
    expect(writes()).toHaveLength(0);
  },
);

it("retries a failed first-page refresh instead of resuming the previous persona cursor", async () => {
  const normal = h.request.getMockImplementation();
  let firstPageReads = 0;
  h.request.mockImplementation((path, init) => {
    if (path.includes("/personas?")) {
      if (path.includes("cursor="))
        return Promise.resolve({
          personas: [{ ...persona, id: "wrong-page", name: "Wrong page" }],
          nextCursor: null,
        });
      firstPageReads++;
      if (firstPageReads === 2)
        return Promise.reject(Error("Persona refresh unavailable"));
      return Promise.resolve({
        personas: [
          {
            ...persona,
            name: firstPageReads > 2 ? "Refreshed persona" : "Maya",
          },
        ],
        nextCursor: "retained-page-two",
      });
    }
    return normal?.(path, init);
  });
  render(<PersonaWorkspace notify={vi.fn()} />);
  await screen.findByRole("button", { name: "Open persona Maya" });
  click("Refresh personas");
  await screen.findByText("Persona refresh unavailable");
  expect(
    screen.getByRole("button", { name: "Open persona Maya" }),
  ).toBeTruthy();
  click("Retry personas");
  await screen.findByRole("button", { name: "Open persona Refreshed persona" });
  expect(firstPageReads).toBe(3);
  expect(
    h.request.mock.calls
      .filter(([path]) => path.includes("/personas?"))
      .every(([path]) => !path.includes("cursor=")),
  ).toBe(true);
  expect(
    screen.queryByRole("button", { name: "Open persona Wrong page" }),
  ).toBeNull();
});

it("retries an initial image-list failure inside the editor before accepting a base choice", async () => {
  const normal = h.request.getMockImplementation();
  let mediaReads = 0;
  h.request.mockImplementation((path, init) => {
    if (path.includes("/media?")) {
      mediaReads++;
      if (mediaReads === 1)
        return Promise.reject(Error("Initial images unavailable"));
      return Promise.resolve({ media: [image], nextCursor: "image-page-two" });
    }
    return normal?.(path, init);
  });
  render(<PersonaWorkspace notify={vi.fn()} />);
  await open();
  await screen.findByText("Initial images unavailable");
  expect(
    screen
      .getByRole("dialog")
      .contains(screen.getByRole("button", { name: "Retry images" })),
  ).toBe(true);
  expect(screen.queryByLabelText("Image image-a · version 4")).toBeNull();
  click("Retry images");
  await screen.findByLabelText("Image image-a · version 4");
  expect(
    h.request.mock.calls
      .filter(([path]) => path.includes("/media?"))
      .every(([path]) => !path.includes("cursor=")),
  ).toBe(true);
  expect(writes()).toHaveLength(0);
});

it.each(["failed", "stale"])(
  "removes an archived persona immediately even with a %s list refresh",
  async (mode) => {
    const normal = h.request.getMockImplementation();
    let lists = 0;
    h.request.mockImplementation((path, init) =>
      path.includes("/personas?") && ++lists > 1
        ? mode === "failed"
          ? Promise.reject(Error("List refresh failed"))
          : Promise.resolve({ personas: [clone(persona)] })
        : normal?.(path, init),
    );
    render(<PersonaWorkspace notify={vi.fn()} />);
    await open();
    click("Archive persona");
    click("Confirm archive persona");
    if (mode === "failed") await screen.findByText("List refresh failed");
    else await screen.findByText("No saved personas");
    expect(
      screen.queryByRole("button", { name: "Open persona Maya" }),
    ).toBeNull();
  },
);
it.each(["failed", "stale"])(
  "keeps the confirmed edited version after a %s list refresh",
  async (mode) => {
    persona = {
      ...persona,
      baseMediaId: "image-a",
      baseMediaVersion: 4,
      baseReviewedAt: "2026-12-16T00:00:00Z",
    };
    const original = clone(persona),
      normal = h.request.getMockImplementation();
    let lists = 0;
    h.request.mockImplementation((path, init) => {
      if (path.includes("/personas?") && ++lists > 1)
        return mode === "failed"
          ? Promise.reject(Error("List refresh failed"))
          : Promise.resolve({ personas: [original] });
      return normal?.(path, init);
    });
    render(<PersonaWorkspace notify={vi.fn()} />);
    await open();
    fireEvent.change(screen.getByLabelText("Persona name"), {
      target: { value: "Maya revised" },
    });
    click("Save profile changes");
    await screen.findByText(/Saved version 3 · Base review required/);
    click("Close persona");
    await screen.findByRole("button", { name: "Open persona Maya revised" });
    expect(screen.getByText("Version 3 · Base review required")).toBeTruthy();
    expect(screen.queryByText("Version 2 · Base reviewed")).toBeNull();
  },
);
it("reconciles authoritative conflict readback into the list", async () => {
  const normal = h.request.getMockImplementation();
  h.request.mockImplementation((path, init) => {
    if (init?.method === "PATCH") {
      persona = { ...persona, name: "Other editor", version: 5 };
      return Promise.reject(
        Object.assign(Error("Persona changed"), { status: 409 }),
      );
    }
    return normal?.(path, init);
  });
  render(<PersonaWorkspace notify={vi.fn()} />);
  await open();
  fireEvent.change(screen.getByLabelText("Persona name"), {
    target: { value: "Local edit" },
  });
  click("Save profile changes");
  await screen.findByText("Persona changed");
  click("Reload saved persona");
  await screen.findByDisplayValue("Other editor");
  click("Close persona");
  expect(
    await screen.findByRole("button", { name: "Open persona Other editor" }),
  ).toBeTruthy();
  expect(screen.getByText("Version 5 · Base review required")).toBeTruthy();
});
it.each(["ready", "failed"])(
  "preserves a %s preview when the same saved base is selected again",
  async (outcome) => {
    persona = { ...persona, baseMediaId: "image-a", baseMediaVersion: 4 };
    render(<PersonaWorkspace notify={vi.fn()} />);
    await open();
    click("Use saved base image version 4");
    if (outcome === "ready")
      fireEvent.load(screen.getByAltText("Selected persona base"));
    else fireEvent.error(screen.getByAltText("Selected persona base"));
    click("Use saved base image version 4");
    if (outcome === "ready")
      expect(
        screen.getByRole("button", { name: "Review selected base image" }),
      ).toHaveProperty("disabled", false);
    else
      expect(
        screen.getByRole("button", { name: "Retry image preview" }),
      ).toBeTruthy();
  },
);
it("refreshes removed gallery choices after failed base review without enabling the stale selection", async () => {
  const normal = h.request.getMockImplementation();
  let removed = false;
  h.request.mockImplementation((path, init) => {
    if (path.endsWith("/base-review")) {
      removed = true;
      return Promise.reject(
        Object.assign(Error("Choose verified image media in this workspace."), {
          status: 400,
        }),
      );
    }
    if (removed && path.includes("/media?"))
      return Promise.resolve({ media: [], nextCursor: null });
    return normal?.(path, init);
  });
  render(<PersonaWorkspace notify={vi.fn()} />);
  await open();
  fireEvent.click(await screen.findByLabelText("Image image-a · version 4"));
  fireEvent.load(screen.getByAltText("Selected persona base"));
  click("Review selected base image");
  click("Confirm base image");
  await screen.findByText("Choose verified image media in this workspace.");
  click("Reload saved persona");
  await waitFor(() =>
    expect(screen.getByLabelText("Persona name")).toHaveProperty(
      "disabled",
      false,
    ),
  );
  click("Refresh images");
  await screen.findByText("No verified images in this workspace.");
  expect(screen.queryByLabelText("Image image-a · version 4")).toBeNull();
  expect(screen.queryByAltText("Selected persona base")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Confirm base image" }),
  ).toBeNull();
});

it("does not let a delayed list read undo a newer authoritative profile read", async () => {
  const normal = h.request.getMockImplementation();
  const original = clone(persona);
  let lists = 0,
    finish!: (value: unknown) => void;
  h.request.mockImplementation((path, init) =>
    path.includes("/personas?") && ++lists > 1
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : normal?.(path, init),
  );
  render(<PersonaWorkspace notify={vi.fn()} />);
  await open();
  click("Refresh personas");
  await waitFor(() => expect(finish).toBeTruthy());
  persona = { ...persona, name: "Current persona", version: 6 };
  click("Reload saved persona");
  await screen.findByDisplayValue("Current persona");
  click("Close persona");
  await act(async () => finish({ personas: [original], nextCursor: null }));
  expect(
    screen.getByRole("button", { name: "Open persona Current persona" }),
  ).toBeTruthy();
  expect(screen.getByText("Version 6 · Base review required")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Open persona Maya" }),
  ).toBeNull();
});
it("removes a persona from local choices when authoritative reload confirms removal", async () => {
  const normal = h.request.getMockImplementation();
  let missing = false;
  h.request.mockImplementation((path, init) =>
    missing && path.endsWith("/personas/persona-a")
      ? Promise.reject(
          Object.assign(Error("Persona not found"), { status: 404 }),
        )
      : normal?.(path, init),
  );
  render(<PersonaWorkspace notify={vi.fn()} />);
  await open();
  missing = true;
  click("Reload saved persona");
  await screen.findByText("Persona not found");
  expect(screen.queryByLabelText("Persona name")).toBeNull();
  expect(screen.queryByAltText("Selected persona base")).toBeNull();
  click("Close persona");
  expect(
    screen.queryByRole("button", { name: "Open persona Maya" }),
  ).toBeNull();
  click("Refresh personas");
  await screen.findByText("No saved personas");
  expect(
    screen.queryByRole("button", { name: "Open persona Maya" }),
  ).toBeNull();
});

it("respects a newer complete list omitting a previously opened persona", async () => {
  render(<PersonaWorkspace notify={vi.fn()} />);
  await open();
  click("Close persona");
  archived = true;
  click("Refresh personas");
  await screen.findByText("No saved personas");
  expect(
    screen.queryByRole("button", { name: "Open persona Maya" }),
  ).toBeNull();
});
it("reconciles an uncertain committed archive through a successful empty refresh", async () => {
  const normal = h.request.getMockImplementation();
  h.request.mockImplementation((path, init) => {
    if (init?.method === "DELETE") {
      archived = true;
      return Promise.reject(Error("Archive response lost"));
    }
    return normal?.(path, init);
  });
  render(<PersonaWorkspace notify={vi.fn()} />);
  await open();
  click("Archive persona");
  click("Confirm archive persona");
  await screen.findByText("Archive response lost");
  click("Close persona");
  click("Refresh personas");
  await screen.findByText("No saved personas");
  expect(
    screen.queryByRole("button", { name: "Open persona Maya" }),
  ).toBeNull();
  expect(writes()).toHaveLength(1);
});
it("does not re-add opened records missing from a fresh first page, but keeps their version floor if later listed", async () => {
  const normal = h.request.getMockImplementation();
  let refreshed = false;
  const old = clone(persona);
  h.request.mockImplementation((path, init) => {
    if (refreshed && path.includes("/personas?"))
      return Promise.resolve(
        path.includes("cursor=")
          ? { personas: [old], nextCursor: null }
          : {
              personas: [
                { ...old, id: "other-persona", name: "Other persona" },
              ],
              nextCursor: "next-page",
            },
      );
    return normal?.(path, init);
  });
  render(<PersonaWorkspace notify={vi.fn()} />);
  await open();
  persona = { ...persona, name: "Updated Maya", version: 6 };
  click("Reload saved persona");
  await screen.findByDisplayValue("Updated Maya");
  click("Close persona");
  refreshed = true;
  click("Refresh personas");
  await screen.findByRole("button", { name: "Open persona Other persona" });
  expect(
    screen.queryByRole("button", { name: "Open persona Updated Maya" }),
  ).toBeNull();
  click("Load more personas");
  await screen.findByRole("button", { name: "Open persona Updated Maya" });
  expect(screen.getByText("Version 6 · Base review required")).toBeTruthy();
});
it("preserves an authoritative receipt newer than an in-flight list that omits its ID", async () => {
  const normal = h.request.getMockImplementation();
  let lists = 0,
    finish!: (value: unknown) => void;
  h.request.mockImplementation((path, init) =>
    path.includes("/personas?") && ++lists > 1
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : normal?.(path, init),
  );
  render(<PersonaWorkspace notify={vi.fn()} />);
  await open();
  click("Refresh personas");
  await waitFor(() => expect(finish).toBeTruthy());
  persona = { ...persona, name: "Newer receipt", version: 6 };
  click("Reload saved persona");
  await screen.findByDisplayValue("Newer receipt");
  click("Close persona");
  await act(async () => finish({ personas: [], nextCursor: null }));
  expect(
    screen.getByRole("button", { name: "Open persona Newer receipt" }),
  ).toBeTruthy();
});

it("keeps the latest listed review when a slower detail read finishes", async () => {
  persona = {
    ...persona,
    baseMediaId: image.id,
    baseMediaVersion: image.version,
    baseReviewedAt: "2026-12-15T00:00:00Z",
  };
  const older = clone(persona);
  const normal = h.request.getMockImplementation();
  let finishList!: (reply: unknown) => void,
    finishRead!: (reply: unknown) => void,
    lists = 0;
  h.request.mockImplementation((path, init) => {
    if (path.includes("/personas?") && ++lists > 1)
      return new Promise((resolve) => {
        finishList = resolve;
      });
    if (path.endsWith("/personas/persona-a"))
      return new Promise((resolve) => {
        finishRead = resolve;
      });
    return normal?.(path, init);
  });
  render(<PersonaWorkspace notify={vi.fn()} />);
  await screen.findByRole("button", { name: "Open persona Maya" });
  click("Refresh personas");
  click("Open persona Maya");
  await waitFor(() => expect(finishRead).toBeTruthy());
  const newer = {
    ...older,
    version: 3,
    baseReviewedAt: null,
    name: "Maya updated",
  };
  await act(async () => finishList({ personas: [newer], nextCursor: null }));
  expect(screen.getByText("Version 3 · Base review required")).toBeTruthy();
  await act(async () => finishRead({ persona: older }));
  expect(screen.getByLabelText("Persona name")).toHaveProperty(
    "value",
    "Maya updated",
  );
  expect(
    screen.getByText(/Saved version 3 · Base review required/),
  ).toBeTruthy();
  click("Close persona");
  expect(screen.getByText("Version 3 · Base review required")).toBeTruthy();
  expect(writes()).toHaveLength(0);
});

it("keeps page order on readback", async () => {
  h.request.mockResolvedValueOnce({
    personas: [clone(persona), { ...persona, id: "other", name: "Other" }],
    nextCursor: null,
  });
  render(<PersonaWorkspace notify={vi.fn()} />);
  await open();
  click("Close persona");
  expect(
    screen
      .getAllByRole("button", { name: /Open persona/ })
      .map((button) => button.textContent),
  ).toEqual(["Open persona Maya", "Open persona Other"]);
});

it("blocks a superseded editor without erasing a local edit after refresh", async () => {
  persona = {
    ...persona,
    baseMediaId: image.id,
    baseMediaVersion: image.version,
    baseReviewedAt: "2026-12-15T00:00:00Z",
  };
  const normal = h.request.getMockImplementation();
  let finishList!: (reply: unknown) => void,
    lists = 0;
  h.request.mockImplementation((path, init) =>
    path.includes("/personas?") && ++lists > 1
      ? new Promise((resolve) => {
          finishList = resolve;
        })
      : normal?.(path, init),
  );
  render(<PersonaWorkspace notify={vi.fn()} />);
  await screen.findByRole("button", { name: "Open persona Maya" });
  click("Refresh personas");
  await open();
  fireEvent.change(screen.getByLabelText("Persona name"), {
    target: { value: "Local edit" },
  });
  persona = {
    ...persona,
    version: 3,
    baseReviewedAt: null,
    name: "Maya updated",
  };
  await act(async () =>
    finishList({ personas: [clone(persona)], nextCursor: null }),
  );
  expect(screen.getByDisplayValue("Local edit")).toBeTruthy();
  expect(screen.queryByText(/Saved version 2 · Base reviewed/)).toBeNull();
  expect(
    screen.getByRole("button", { name: "Save profile changes" }),
  ).toHaveProperty("disabled", true);
  expect(
    screen.getByText(/Reload the saved persona before another change/),
  ).toBeTruthy();
  click("Reload saved persona");
  await screen.findByDisplayValue("Maya updated");
  expect(
    screen.getByText(/Saved version 3 · Base review required/),
  ).toBeTruthy();
  expect(writes()).toHaveLength(0);
});
