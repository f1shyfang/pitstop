// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createEmptyProfile } from "../domain/model";
import { PdfReview } from "./pdf-review";

afterEach(cleanup);
const profile = createEmptyProfile("workspace");
const preview = {
  workspaceId: profile.workspaceId,
  revision: profile.revision,
  candidates: [
    { field: "name", options: ["Old Workshop", "New Workshop"] },
    { field: "voice", options: ["Use direct language."] },
    { field: "colours", options: ["Navy and cream"] },
  ],
};
function setup() {
  const request = vi
    .fn()
    .mockResolvedValueOnce({ available: true })
    .mockResolvedValue(preview);
  const mutate = vi.fn();
  const props = { profile, request, mutate, disabled: false };
  const { rerender } = render(<PdfReview {...props} />);
  return {
    request,
    mutate,
    update: (revision: number) =>
      rerender(<PdfReview {...props} profile={{ ...profile, revision }} />),
  };
}
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
async function upload() {
  const file = new File(["%PDF-1.4"], "private.pdf", {
    type: "application/pdf",
  });
  fireEvent.change(await screen.findByLabelText("Brand kit PDF"), {
    target: { files: [file] },
  });
  click("Review PDF");
  expect(screen.queryByText(/Conflicting values/)).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: /permission/ }));
  click("Review PDF");
  await screen.findByText(/Conflicting values/);
  return file;
}
it("requires rights, keeps conflicts unselected and saves only the reviewed correction", async () => {
  const { request, mutate, update } = setup();
  const file = await upload();
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith(
    "/api/brand/:workspaceId/pdf-preview",
    expect.objectContaining({
      method: "POST",
      body: file,
      headers: {
        "Content-Type": "application/pdf",
        "X-Brand-Pdf-Rights": "confirmed",
        "X-Brand-Revision": "0",
      },
    }),
  );
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(screen.getByLabelText("New Workshop"));
  fireEvent.change(screen.getByLabelText("Review Brand name"), {
    target: { value: "Reviewed Workshop" },
  });
  fireEvent.click(screen.getByLabelText("Use direct language."));
  expect(mutate).not.toHaveBeenCalled();
  mutate.mockResolvedValueOnce({
    profile: {
      ...profile,
      revision: 1,
      fields: { name: { value: "Reviewed Workshop" } },
    },
  });
  click("Save Brand name");
  await screen.findByText(/Saved 1 · Corrected 1/);
  update(1);
  expect(mutate).toHaveBeenCalledExactlyOnceWith(
    "/api/brand/:workspaceId/profile",
    "PATCH",
    { patch: { name: "Reviewed Workshop" } },
  );
  click("Skip Colours");
  expect(screen.getByText(/Skipped 1/)).toBeTruthy();
  mutate.mockResolvedValueOnce({
    profile: {
      ...profile,
      revision: 2,
      rules: [{ kind: "do", text: "Use direct language." }],
    },
  });
  click("Add voice as a Do rule");
  await screen.findByText(/Saved 2 · Corrected 1/);
  update(2);
  expect(mutate).toHaveBeenLastCalledWith(
    "/api/brand/:workspaceId/rules",
    "POST",
    { kind: "do", text: "Use direct language." },
  );
  click("Finish review");
  expect(screen.queryByText("New Workshop")).toBeNull();
  expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(
    false,
  );
});
it("removes previews on a revision change and cannot save the outdated selection", async () => {
  const { mutate, update } = setup();
  await upload();
  fireEvent.click(screen.getByLabelText("Old Workshop"));
  update(1);
  expect(screen.getByRole("alert").textContent).toContain("profile changed");
  expect(screen.queryByText("Save Brand name")).toBeNull();
  expect(screen.queryByText("Old Workshop")).toBeNull();
  expect(mutate).not.toHaveBeenCalled();
});
it("drops unapproved values on access loss without exposing the denial payload", async () => {
  const { mutate } = setup();
  await upload();
  fireEvent.click(screen.getByLabelText("Old Workshop"));
  mutate.mockRejectedValueOnce({ status: 403, message: "private payload" });
  click("Save Brand name");
  await waitFor(() => expect(screen.queryByText("Old Workshop")).toBeNull());
  expect(screen.queryByText("private payload")).toBeNull();
});

it("counts an edited choice matching another offered value as a resolved conflict", async () => {
  const { mutate } = setup();
  await upload();
  fireEvent.click(screen.getByLabelText("Old Workshop"));
  fireEvent.change(screen.getByLabelText("Review Brand name"), {
    target: { value: "New Workshop" },
  });
  mutate.mockResolvedValueOnce({
    profile: {
      ...profile,
      revision: 1,
      fields: { name: { value: "New Workshop" } },
    },
  });
  click("Save Brand name");
  await screen.findByText(/Saved 1 · Corrected 0/);
});
