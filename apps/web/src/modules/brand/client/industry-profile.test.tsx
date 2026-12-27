// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SocialPostEditor } from "@/modules/creative/social-posts/client/social-post-editor";
import { createEmptyProfile } from "../domain/model";
import { BrandProfileClient, type BrandRequest } from "./brand-client";
import { IndustryProfileEditor } from "./industry-profile";
import { IndustryProfileScope } from "./industry-profile-scope";

const workspaceId = "w-1";
const initial = {
  status: "ready",
  actor: { id: "actor-a" },
  selectedWorkspace: { id: workspaceId, role: "owner", joinedAt: "yesterday" },
  generation: 1,
  signOutPending: false,
};
let identity = initial;
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => ({ ...identity, current: () => identity }),
}));
vi.mock("@/components/fastlane/app", () => ({ InfoRow: () => null }));

beforeEach(() => {
  identity = initial;
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const button = (name: string) =>
  screen.getByRole("button", { name }) as HTMLButtonElement;
const click = (name: string) => fireEvent.click(button(name));
const edit = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const editor = (niche = "Software") => (
  <IndustryProfileScope>
    <IndustryProfileEditor workspaceId={workspaceId} niche={niche} />
  </IndustryProfileScope>
);
const studio = (
  <IndustryProfileScope>
    <SocialPostEditor workspaceId={workspaceId} scope={{}} />
  </IndustryProfileScope>
);

it("suggests from the loaded niche, keeps edits while comparing templates and checks local copy without a generation request", async () => {
  const profile = createEmptyProfile(workspaceId);
  profile.fields.niche = {
    value: "Medical software",
    provenance: { source: "user" },
  };
  profile.fields.whoBuys = {
    value: "A saved customer description",
    provenance: { source: "user" },
  };
  const request = vi.fn(async (path: string) => {
    if (path.endsWith("/profile")) return profile;
    return {
      revision: profile.revision,
      pronunciation: { confirmed: false },
      media: [],
      mediaAvailable: false,
    };
  });
  const view = render(
    <IndustryProfileScope>
      <BrandProfileClient
        workspace={{ id: workspaceId, status: "ready", generation: 1 }}
        request={request as BrandRequest}
        notify={vi.fn()}
      />
    </IndustryProfileScope>,
  );
  await screen.findByText(/Start with Healthcare guidance/);
  click("Review industry profile");
  expect(
    screen.getByDisplayValue("Clinical and care operations teams"),
  ).toBeTruthy();
  edit("Suggested audience", "Pharmacists");
  edit("Voice guidance", "Check the evidence.");
  edit("Private terms", "Project [X]");
  edit("Competitor names", "A+B");
  edit("Industry", "finance");
  expect(screen.getByDisplayValue("Finance and risk teams")).toBeTruthy();
  edit("Industry", "healthcare");
  expect(screen.getByDisplayValue("Pharmacists")).toBeTruthy();
  click("Use in Studio");
  expect(
    screen.getByRole("link", { name: "Open Studio" }).getAttribute("href"),
  ).toBe("/studio/create");
  expect(request).toHaveBeenCalledTimes(2);
  expect(profile.fields.whoBuys.value).toBe("A saved customer description");
  view.rerender(studio);
  fireEvent.click(screen.getByText("Check a draft locally"));
  expect(screen.getByText("Voice · Check the evidence.")).toBeTruthy();
  expect(screen.getByText("Audience · Pharmacists")).toBeTruthy();
  const text = "📣 Miracle! A+B is garbage. Project [X] cures 50% of cases.";
  edit("Local draft", text);
  fireEvent.click(screen.getByText("Optional review (5)"));
  const draft = screen.getByLabelText("Local draft") as HTMLTextAreaElement;
  for (const [name, expected] of [
    ["Tone · Show phrase", "Miracle"],
    ["Competitor comparison · Show phrase", "A+B is garbage"],
    ["Confidentiality · Show phrase", "Project [X]"],
    ["Claim · Show next of 2", "cures"],
    ["Claim · Show next of 2", "50%"],
  ]) {
    click(name);
    expect(draft.value.slice(draft.selectionStart, draft.selectionEnd)).toBe(
      expected,
    );
    expect(draft.value).toBe(text);
  }
  expect(screen.queryByText("Project [X]")).toBeNull();
  edit("Local draft", "A+B also supports this workflow.");
  expect(screen.queryByText(/Optional review/)).toBeNull();
  click("Clear local draft");
  expect(draft.value).toBe("");
  expect(fetch).not.toHaveBeenCalled();
});

it("rejects invalid edits, keeps the applied profile on cancel and removes it only on request", () => {
  const view = render(editor());
  click("Review industry profile");
  edit("Voice guidance", "   ");
  expect(button("Use in Studio").disabled).toBe(true);
  edit("Voice guidance", "Measured");
  edit("Tone to avoid", "word\n".repeat(41));
  expect(button("Use in Studio").disabled).toBe(true);
  edit("Tone to avoid", "effortless");
  click("Use in Studio");
  click("Edit industry profile");
  edit("Voice guidance", "Changed");
  click("Cancel profile edits");
  click("Edit industry profile");
  expect(screen.getByDisplayValue("Measured")).toBeTruthy();
  click("Cancel profile edits");
  click("Clear industry profile");
  view.rerender(studio);
  expect(screen.queryByText("Check a draft locally")).toBeNull();
});

it.each([
  { actor: { id: "actor-b" } },
  { generation: 2 },
  { selectedWorkspace: { ...initial.selectedWorkspace, id: "w-2" } },
  { selectedWorkspace: { ...initial.selectedWorkspace, role: "member" } },
  { status: "signed_out" },
  { signOutPending: true },
])("discards applied and unsaved guidance on scope transition %o", (change) => {
  const view = render(editor());
  click("Review industry profile");
  edit("Private terms", "Project A");
  click("Use in Studio");
  click("Edit industry profile");
  edit("Private terms", "Project B");
  identity = { ...initial, ...change };
  view.rerender(editor());
  expect(screen.queryByDisplayValue("Project B")).toBeNull();
  identity = initial;
  view.rerender(editor());
  click("Review industry profile");
  expect(screen.queryByDisplayValue("Project A")).toBeNull();
});

it("does not transfer a stale action into a newer generation", () => {
  const view = render(editor());
  click("Review industry profile");
  identity = { ...initial, generation: 2 };
  click("Use in Studio");
  view.rerender(studio);
  expect(screen.queryByText("Check a draft locally")).toBeNull();
});

it("clears the local draft when workspace access changes", () => {
  const view = render(editor("Unlisted sector"));
  expect(screen.getByText(/Start with General guidance/)).toBeTruthy();
  click("Review industry profile");
  click("Use in Studio");
  view.rerender(studio);
  fireEvent.click(screen.getByText("Check a draft locally"));
  edit("Local draft", "Private draft");
  identity = { ...initial, generation: 2 };
  view.rerender(
    <IndustryProfileScope>
      <SocialPostEditor workspaceId={workspaceId} scope={{}} />
    </IndustryProfileScope>,
  );
  expect(screen.queryByLabelText("Local draft")).toBeNull();
  expect(screen.queryByDisplayValue("Private draft")).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});
