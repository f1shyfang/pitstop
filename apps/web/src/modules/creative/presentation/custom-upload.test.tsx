// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { StudioBuilder } from "./studio-builder";

const identity = {
  status: "ready",
  actor: { id: "actor" },
  selectedWorkspace: { id: "workspace-a" },
  generation: 1,
  current: () => identity,
};
const upload = vi.fn();
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => identity,
}));
vi.mock("@/lib/client/api-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client/api-fetch")>()),
  useWorkspaceApi: () => ({
    request: async (path: string, init: RequestInit) => {
      if (path.includes("/creative/media?")) return { media: [] };
      if (path.endsWith("/creative/media/uploads")) return upload(init);
      throw new Error(path);
    },
  }),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, sessionId: "session" }),
}));
afterEach(cleanup);

it.each([
  ["image", "png"],
  ["video", "mp4"],
])(
  "uploads %s after Strict Mode replay and discards a late reselection after switching workspaces",
  async (kind, extension) => {
    identity.selectedWorkspace = { id: "workspace-a" };
    identity.generation = 1;
    upload.mockReset();
    const type = `${kind}/${extension}`;
    const ready = {
      status: "ready",
      media: {
        id: "asset",
        status: "ready",
        mediaType: kind,
        mimeType: type,
        context: "custom",
        bytes: 3,
        version: 2,
      },
    };
    const pending = Promise.withResolvers<typeof ready>();
    upload.mockResolvedValueOnce(ready).mockReturnValueOnce(pending.promise);
    const builder = () => (
      <StrictMode>
        <StudioBuilder slug="custom" notify={vi.fn()} onSaved={vi.fn()} />
      </StrictMode>
    );
    const view = render(builder());
    const select = () =>
      fireEvent.change(screen.getByLabelText("Upload media"), {
        target: {
          files: [new File([extension], `test.${extension}`, { type })],
        },
      });
    const save = () =>
      screen.getByRole<HTMLButtonElement>("button", { name: "Save draft" });
    if (kind === "video")
      fireEvent.click(screen.getByRole("button", { name: kind }));
    await waitFor(() =>
      expect(screen.queryByText("Loading verified media…")).toBeNull(),
    );
    await act(async () => {
      select();
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(upload).toHaveBeenCalledWith(
      expect.objectContaining({ method: "POST" }),
    );
    await waitFor(() => expect(save().disabled).toBe(false));

    select();
    expect(upload).toHaveBeenCalledTimes(2);
    const signal = upload.mock.calls[1][0].signal;
    expect(signal.aborted).toBe(false);
    identity.selectedWorkspace = { id: "workspace-b" };
    identity.generation++;
    view.rerender(builder());
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve(ready));
    expect(screen.queryByRole("radio")).toBeNull();
    expect(save().disabled).toBe(true);
  },
);
