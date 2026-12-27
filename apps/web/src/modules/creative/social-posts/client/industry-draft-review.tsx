"use client";

import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/fastlane/ui";
import {
  type IndustryProfile,
  reviewCopy,
} from "@/modules/brand/domain/industry-profile";

const categories = {
  evidence: "Claim",
  confidentiality: "Confidentiality",
  competitor: "Competitor comparison",
  tone: "Tone",
};

export function ReviewedDraft({
  label,
  value,
  onChange,
  disabled = false,
  profile,
  local = false,
}: {
  label: string;
  value: string;
  onChange(value: string): void;
  disabled?: boolean;
  profile?: IndustryProfile;
  local?: boolean;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  // Textarea selection uses LF offsets, even when the saved revision has CRLF.
  const displayed = value.replace(/\r\n?/g, "\n");
  const findings = useMemo(
    () => (profile ? reviewCopy(displayed, profile) : []),
    [displayed, profile],
  );
  return (
    <>
      <label>
        {label}
        <textarea
          ref={field}
          rows={6}
          value={value}
          disabled={disabled}
          maxLength={local ? 10000 : undefined}
          autoComplete={local ? "off" : undefined}
          spellCheck={local ? false : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
      {profile && findings.length > 0 && (
        <details style={{ marginBlock: 8 }}>
          <summary>Optional review ({findings.length})</summary>
          <p>These local checks do not change validation or approval.</p>
          {Object.entries(categories).map(([kind, title]) => {
            const group = findings.filter((item) => item.kind === kind);
            if (!group.length) return null;
            return (
              <div key={kind} style={{ marginTop: 12 }}>
                <p>{group[0].question}</p>
                <Button
                  disabled={disabled}
                  onClick={() => {
                    const input = field.current;
                    if (!input || input.value !== displayed) return;
                    const next =
                      group.find((item) => item.start >= input.selectionEnd) ??
                      group[0];
                    input.focus();
                    input.setSelectionRange(next.start, next.end);
                  }}
                >
                  {title} ·{" "}
                  {group.length === 1
                    ? "Show phrase"
                    : `Show next of ${group.length}`}
                </Button>
              </div>
            );
          })}
        </details>
      )}
    </>
  );
}

// This text never becomes a brief or a revision. A user can try the checks
// locally even when paid generation is unavailable for the workspace.
export function LocalDraftReview({ profile }: { profile: IndustryProfile }) {
  const [text, setText] = useState("");
  return (
    <details>
      <summary>Check a draft locally</summary>
      <p>Audience · {profile.audience}</p>
      <p>Voice · {profile.voice}</p>
      <p>
        This draft stays on this page. Checks can miss issues. Nothing is sent
        or saved.
      </p>
      <ReviewedDraft
        label="Local draft"
        value={text}
        onChange={setText}
        profile={profile}
        local
      />
      {text && <Button onClick={() => setText("")}>Clear local draft</Button>}
    </details>
  );
}
