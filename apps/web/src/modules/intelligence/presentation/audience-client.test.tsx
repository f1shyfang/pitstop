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
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/client/api-fetch";
import { AudienceClient } from "./client";

const h = vi.hoisted(() => ({
  request: vi.fn(),
  workspace: {
    status: "ready",
    actor: { id: "actor-a" },
    selectedWorkspace: { id: "workspace-a", role: "owner" },
    generation: 1,
  },
}));
vi.mock("@/lib/client/api-fetch", async (original) => ({
  ...(await original<object>()),
  useWorkspaceApi: () => ({ request: h.request }),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => ({ ...h.workspace, current: () => h.workspace }),
}));
const a = {
  id: "10000000-0000-4000-8000-000000000001",
  name: "Audience A",
  description: "Original A description",
  version: 2,
  position: 0,
};
const b = {
  id: "10000000-0000-4000-8000-000000000002",
  name: "Audience B",
  description: "Original B description",
  version: 3,
  position: 1,
};
const page = (items = [a, b], setVersion = 5) => ({ items, setVersion });
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const writes = () =>
  h.request.mock.calls.filter(([, init]) => init?.method === "PUT");
beforeEach(() => {
  h.request.mockReset();
  h.workspace = {
    status: "ready",
    actor: { id: "actor-a" },
    selectedWorkspace: { id: "workspace-a", role: "owner" },
    generation: 1,
  };
  h.request.mockResolvedValue(page());
});
afterEach(cleanup);
it("stages descriptions and stable ordering and sends one exact atomic Done", async () => {
  const notify = vi.fn();
  h.request.mockImplementation(async (_path, init) =>
    init?.method === "PUT"
      ? page([b, { ...a, description: "Edited A description" }], 6)
      : page(),
  );
  render(<AudienceClient notify={notify} />);
  await screen.findByDisplayValue(a.name);
  fireEvent.change(screen.getAllByLabelText("Audience description")[0], {
    target: { value: "Edited A description" },
  });
  fireEvent.click(
    screen.getAllByRole("button", { name: "Move audience down" })[0],
  );
  expect(
    screen
      .getAllByLabelText("Audience name")
      .map((node) => (node as HTMLInputElement).value),
  ).toEqual([b.name, a.name]);
  expect(
    screen
      .getAllByLabelText("Audience description")
      .map((node) => (node as HTMLInputElement).value),
  ).toEqual([b.description, "Edited A description"]);
  expect(writes()).toHaveLength(0);
  click("Done");
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(writes()[0][1].body)).toEqual({
    expectedSetVersion: 5,
    items: [
      { id: b.id, name: b.name, description: b.description },
      { id: a.id, name: a.name, description: "Edited A description" },
    ],
  });
  await waitFor(() => expect(notify).toHaveBeenCalledWith("Audiences saved"));
});
it("retains exact staged edits after conflict and explicitly reloads before a fresh edit", async () => {
  let fail = true;
  let reads = 0;
  h.request.mockImplementation(async (_path, init) => {
    if (init?.method === "PUT") {
      if (fail) {
        fail = false;
        throw new ApiError("CONFLICT", "Changed by another owner", 409);
      }
      return page([{ ...a, name: "Fresh edit" }, b], 7);
    }
    return ++reads === 1
      ? page()
      : page([{ ...a, name: "Other owner name" }, b], 6);
  });
  render(<AudienceClient notify={vi.fn()} />);
  await screen.findByDisplayValue(a.name);
  fireEvent.change(screen.getAllByLabelText("Audience name")[0], {
    target: { value: "My staged name" },
  });
  click("Done");
  await screen.findByText("Changed by another owner");
  expect(screen.getByDisplayValue("My staged name")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Done" })).toHaveProperty(
    "disabled",
    true,
  );
  click("Reload current audiences");
  expect(writes()).toHaveLength(1);
  expect(reads).toBe(1);
  click("Confirm reload and replace edits");
  await screen.findByDisplayValue("Other owner name");
  expect(writes()).toHaveLength(1);
  fireEvent.change(screen.getAllByLabelText("Audience name")[0], {
    target: { value: "Fresh edit" },
  });
  click("Done");
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(writes()[1][1].body).expectedSetVersion).toBe(6);
  expect(writes()[1][1].headers["Idempotency-Key"]).not.toBe(
    writes()[0][1].headers["Idempotency-Key"],
  );
});
it("does not enable a blind empty replacement after the initial read fails", async () => {
  h.request.mockRejectedValue(Error("Read unavailable"));
  render(<AudienceClient notify={vi.fn()} />);
  await screen.findByText("Read unavailable");
  expect(screen.getByRole("button", { name: "Done" })).toHaveProperty(
    "disabled",
    true,
  );
  click("Done");
  expect(writes()).toHaveLength(0);
});
it("keeps an uncertain save exact, serializes clicks and blocks edits until a deliberate retry", async () => {
  let fail!: (reason: Error) => void;
  const held = new Promise((_, reject) => {
    fail = reject;
  });
  let count = 0;
  h.request.mockImplementation(async (_path, init) =>
    init?.method === "PUT"
      ? ++count === 1
        ? held
        : page([{ ...a, name: "Staged" }, b], 6)
      : page(),
  );
  render(<AudienceClient notify={vi.fn()} />);
  await screen.findByDisplayValue(a.name);
  fireEvent.change(screen.getAllByLabelText("Audience name")[0], {
    target: { value: "Staged" },
  });
  const done = screen.getByRole("button", { name: "Done" });
  act(() => {
    fireEvent.click(done);
    fireEvent.click(done);
  });
  expect(writes()).toHaveLength(1);
  expect(
    screen.getByRole("button", { name: "Reload current audiences" }),
  ).toHaveProperty("disabled", true);
  await act(async () => fail(new DOMException("Lost reply", "AbortError")));
  await screen.findByText(/could not be confirmed/);
  expect(screen.getByDisplayValue("Staged")).toHaveProperty("disabled", true);
  click("Retry Done");
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(writes()[1]).toEqual(writes()[0]);
});

it("keeps staged edits and exact retry when an explicit held reload fails, then adopts authoritative state before a fresh edit", async () => {
  let reject!: (reason: Error) => void;
  let readCount = 0;
  let putCount = 0;
  h.request.mockImplementation(async (_path, init) => {
    if (init?.method === "PUT") {
      if (++putCount === 1) throw TypeError("Lost committed reply");
      return page([{ ...a, name: "Fresh after read" }, b], 7);
    }
    if (++readCount === 2)
      return new Promise((_, no) => {
        reject = no;
      });
    return readCount === 1
      ? page()
      : page([{ ...a, name: "Committed staged name" }, b], 6);
  });
  render(<AudienceClient notify={vi.fn()} />);
  await screen.findByDisplayValue(a.name);
  fireEvent.change(screen.getAllByLabelText("Audience name")[0], {
    target: { value: "Committed staged name" },
  });
  click("Done");
  await screen.findByText(/could not be confirmed/);
  click("Reload current audiences");
  expect(readCount).toBe(1);
  const reload = screen.getByRole("button", {
    name: "Confirm reload and replace edits",
  });
  act(() => {
    fireEvent.click(reload);
    fireEvent.click(reload);
  });
  expect(readCount).toBe(2);
  expect(screen.getByDisplayValue("Committed staged name")).toHaveProperty(
    "disabled",
    true,
  );
  expect(writes()).toHaveLength(1);
  await act(async () => reject(Error("Readback unavailable")));
  await screen.findByText("Readback unavailable");
  expect(screen.getByRole("button", { name: "Retry Done" })).toBeTruthy();
  click("Confirm reload and replace edits");
  await waitFor(() =>
    expect(screen.getByDisplayValue("Committed staged name")).toHaveProperty(
      "disabled",
      false,
    ),
  );
  expect(writes()).toHaveLength(1);
  fireEvent.change(screen.getAllByLabelText("Audience name")[0], {
    target: { value: "Fresh after read" },
  });
  click("Done");
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(writes()[1][1].body).expectedSetVersion).toBe(6);
  expect(writes()[1][1].headers["Idempotency-Key"]).not.toBe(
    writes()[0][1].headers["Idempotency-Key"],
  );
});
it.each(["actor", "workspace", "generation", "role"])(
  "clears a held audience command across %s change and ignores its late completion",
  async (change) => {
    let finish!: (value: unknown) => void;
    const notify = vi.fn();
    h.request.mockImplementation(async (_path, init) =>
      init?.method === "PUT"
        ? new Promise((yes) => {
            finish = yes;
          })
        : page(),
    );
    const view = render(<AudienceClient notify={notify} />);
    await screen.findByDisplayValue(a.name);
    fireEvent.change(screen.getAllByLabelText("Audience name")[0], {
      target: { value: "Private old scope name" },
    });
    click("Done");
    h.workspace = {
      ...h.workspace,
      actor: { ...h.workspace.actor },
      selectedWorkspace: { ...h.workspace.selectedWorkspace },
    };
    if (change === "actor") h.workspace.actor.id = "actor-b";
    if (change === "workspace")
      h.workspace.selectedWorkspace.id = "workspace-b";
    if (change === "generation") h.workspace.generation++;
    if (change === "role") h.workspace.selectedWorkspace.role = "member";
    view.rerender(<AudienceClient notify={notify} />);
    await screen.findByDisplayValue(a.name);
    await act(async () =>
      finish(page([{ ...a, name: "Private late result" }, b], 6)),
    );
    expect(screen.queryByDisplayValue("Private old scope name")).toBeNull();
    expect(screen.queryByDisplayValue("Private late result")).toBeNull();
    expect(notify).not.toHaveBeenCalled();
    expect(writes()).toHaveLength(1);
  },
);
it("checks current owner authority before a write even before rerender", async () => {
  render(<AudienceClient notify={vi.fn()} />);
  await screen.findByDisplayValue(a.name);
  h.workspace.selectedWorkspace.role = "member";
  click("Done");
  expect(writes()).toHaveLength(0);
});
it("discards a held reload failure after scope replacement without exposing old errors", async () => {
  let reject!: (reason: Error) => void;
  let count = 0;
  h.request.mockImplementation(async () =>
    ++count === 2
      ? new Promise((_, no) => {
          reject = no;
        })
      : page(),
  );
  const view = render(<AudienceClient notify={vi.fn()} />);
  await screen.findByDisplayValue(a.name);
  click("Reload current audiences");
  h.workspace = { ...h.workspace, generation: 2 };
  view.rerender(<AudienceClient notify={vi.fn()} />);
  await screen.findByDisplayValue(a.name);
  await act(async () => reject(Error("Old scoped reload failure")));
  expect(screen.queryByText("Old scoped reload failure")).toBeNull();
  expect(writes()).toHaveLength(0);
});

it("reloads safely through strict mount cleanup without stranding the read guard", async () => {
  render(
    <StrictMode>
      <AudienceClient notify={vi.fn()} />
    </StrictMode>,
  );
  await screen.findByDisplayValue(a.name);
  expect(screen.getByRole("button", { name: "Done" })).toHaveProperty(
    "disabled",
    false,
  );
  expect(writes()).toHaveLength(0);
});

it.each(["same normalized name", "combined byte limit"])(
  "keeps all staged edits correctable before submitting %s",
  async (issue) => {
    const notify = vi.fn();
    const first =
      issue === "same normalized name" ? "Keep this draft" : "月".repeat(3000);
    h.request.mockImplementation(async (_path, init) => {
      if (init?.method !== "PUT") return page();
      const body = JSON.parse(init.body);
      if (new TextEncoder().encode(init.body).length > 16_384)
        throw new ApiError("VALIDATION_ERROR", "Request is too large.", 413);
      if (
        body.items[1].name.normalize("NFKC").trim().toLowerCase() ===
        "audience a"
      )
        throw new ApiError("CONFLICT", "The record changed.", 409);
      return page(
        [
          { ...a, description: first },
          { ...b, name: "New B", description: "Short" },
        ],
        6,
      );
    });
    render(<AudienceClient notify={notify} />);
    await screen.findByDisplayValue(a.name);
    const descriptions = screen.getAllByLabelText("Audience description");
    const second = screen.getAllByLabelText("Audience name")[1];
    fireEvent.change(descriptions[0], { target: { value: first } });
    if (issue === "same normalized name")
      fireEvent.change(second, { target: { value: " Ａudience a " } });
    else
      fireEvent.change(descriptions[1], {
        target: { value: "月".repeat(3000) },
      });
    click("Done");
    await screen.findByRole("alert");
    expect(writes()).toHaveLength(0);
    expect(descriptions[1]).toHaveProperty("disabled", false);
    expect(descriptions[0]).toHaveProperty("value", first);
    fireEvent.change(second, { target: { value: "New B" } });
    fireEvent.change(descriptions[1], { target: { value: "Short" } });
    click("Done");
    await waitFor(() => expect(notify).toHaveBeenCalledWith("Audiences saved"));
    expect(writes()).toHaveLength(1);
    expect(JSON.parse(writes()[0][1].body).items[0].description).toBe(first);
  },
);
it("keeps fields editable after a definitive request size rejection", async () => {
  h.request.mockImplementation(async (_path, init) => {
    if (init?.method !== "PUT") return page();
    throw new ApiError("VALIDATION_ERROR", "Request is too large.", 413);
  });
  render(<AudienceClient notify={vi.fn()} />);
  await screen.findByDisplayValue(a.name);
  const description = screen.getAllByLabelText("Audience description")[0];
  fireEvent.change(description, { target: { value: "Keep staged text" } });
  click("Done");
  await screen.findByRole("alert");
  expect(description).toHaveProperty("disabled", false);
  expect(description).toHaveProperty("value", "Keep staged text");
  expect(screen.queryByText(/audience set changed/)).toBeNull();
});
it("keeps the submitted audience visible when replay returns a later owner's list", async () => {
  const notify = vi.fn();
  let attempts = 0;
  h.request.mockImplementation(async (_path, init) => {
    if (init?.method !== "PUT") return page();
    if (++attempts === 1) throw TypeError("Lost committed reply");
    return page([{ ...a, name: "Later owner edit" }, b], 7);
  });
  render(<AudienceClient notify={notify} />);
  await screen.findByDisplayValue(a.name);
  fireEvent.change(screen.getAllByLabelText("Audience name")[0], {
    target: { value: "My saved name" },
  });
  click("Done");
  await screen.findByText(/could not be confirmed/);
  click("Retry Done");
  await screen.findByText(/audience set changed/);
  expect(screen.getByDisplayValue("My saved name")).toBeTruthy();
  expect(notify).not.toHaveBeenCalled();
  expect(writes()).toHaveLength(2);
  expect(writes()[1]).toEqual(writes()[0]);
  expect(screen.queryByRole("button", { name: "Retry Done" })).toBeNull();
});
