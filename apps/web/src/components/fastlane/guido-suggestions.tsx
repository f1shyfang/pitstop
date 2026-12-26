"use client";

import { useState } from "react";

type Props = {
  workspace: string;
  hasGoal?: boolean;
  owner?: boolean;
  task: string;
  message: string;
  limit: number;
  canInsert?: (message: string) => boolean;
  disabled: boolean;
  onInsert: (message: string) => void;
};

const changelog = "Turn this changelog into a post.";
const buyer = "Explain this feature to a technical buyer.";

// Choose only from fixed prompts. Never interpolate workspace data, history,
// library excerpts or model output into the user's draft.
function prompts({ task, message, hasGoal, owner }: Props) {
  switch (task.toLowerCase()) {
    case "library":
      return [
        "Find examples of technical product launches and cite the sources.",
        "Compare opening lines in posts about developer tools.",
      ];
    case "image":
      return [
        "Outline a diagram for this feature.",
        "Write an accessible caption for this image.",
      ];
    case "video":
    case "script":
      return [
        "Outline a 30-second product demo.",
        "Write an opening line for a technical audience.",
      ];
    case "campaign":
      return [
        "Plan a launch campaign for this update.",
        "Identify the audience and one measurable outcome.",
      ];
  }
  const focus = hasGoal
    ? "Help me connect this update to our workspace goal. Ask for the goal first."
    : hasGoal === false || owner
      ? "Help me define a measurable goal for the next release."
      : "List questions to ask my team before sharing this update.";
  if (/\b(change ?log|release notes?|shipped)\b/i.test(message))
    return [changelog, "Summarize what changed and who benefits.", focus];
  if (/\b(features?|apis?|integration)\b/i.test(message))
    return [buyer, "Give a concrete use case for this feature.", focus];
  return [changelog, buyer, focus];
}

export function GuidoSuggestions(props: Props) {
  const [open, setOpen] = useState(false);
  const { workspace, message, disabled, limit, onInsert } = props;
  const separator = message.trim() ? "\n\n" : "";
  const options = open
    ? prompts(props).filter(
        (prompt) =>
          !message.includes(prompt) &&
          message.length + separator.length + prompt.length <= limit &&
          (props.canInsert?.(message + separator + prompt) ?? true),
      )
    : [];
  return (
    <div style={{ padding: "6px 4px" }}>
      <button
        type="button"
        className="button pill"
        aria-expanded={open}
        disabled={!open && disabled}
        onClick={() => setOpen(!open)}
      >
        {open ? "Hide suggestions" : "Suggest a prompt"}
      </button>
      {open && (
        <div style={{ marginTop: 8, overflowWrap: "anywhere" }}>
          <small>
            Suggestions for {workspace}. Pick one to edit before sending.
          </small>
          <div
            style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}
          >
            {options.map((prompt) => (
              <button
                key={prompt}
                className="button"
                type="button"
                disabled={disabled}
                style={{ whiteSpace: "normal", textAlign: "left" }}
                onClick={() => {
                  onInsert(message + separator + prompt);
                  setOpen(false);
                }}
              >
                {prompt}
              </button>
            ))}
            {!options.length && (
              <small>
                Shorten your message or change tasks for more suggestions.
              </small>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
