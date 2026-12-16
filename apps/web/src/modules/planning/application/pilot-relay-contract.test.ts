import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { renderPilotRelayPrompt } from "./pilot-relay-contract";

const material = {
  system: "You are Guido.",
  history: [],
  context: [],
  user: "Help plan one launch.",
};

it("binds the workspace writing language and its version into the full prompt", () => {
  const rendered = renderPilotRelayPrompt({
    ...material,
    writingLanguage: { source: "workspace", language: "French", version: 3 },
  });

  expect(JSON.parse(rendered.text)).toEqual({
    ...material,
    protocol: "slowlane-guido-full-prompt-v1",
    system: "You are Guido.\nWrite your response in French.",
    writingLanguage: { source: "workspace", language: "French", version: 3 },
  });
  expect(rendered.bytes).toBe(Buffer.byteLength(rendered.text, "utf8"));
  expect(rendered.sha256).toBe(
    createHash("sha256").update(rendered.text, "utf8").digest("hex"),
  );
});

it("distinctly hashes a default and an explicit English preference", () => {
  const defaultPrompt = renderPilotRelayPrompt({
    ...material,
    writingLanguage: { source: "default", language: "English", version: 1 },
  });
  const storedPrompt = renderPilotRelayPrompt({
    ...material,
    writingLanguage: { source: "workspace", language: "English", version: 1 },
  });

  expect(defaultPrompt.sha256).not.toBe(storedPrompt.sha256);
});
