"use client";

import { useState } from "react";
import { Button } from "@/components/fastlane/ui";
import {
  type IndustryProfile,
  industryProfile,
  suggestProfile,
} from "../domain/industry-profile";
import { type Industry, useIndustryProfile } from "./industry-profile-scope";

const labels: Record<Industry, string> = {
  general: "General",
  software: "Software",
  finance: "Finance",
  healthcare: "Healthcare",
};

function starter(niche: string): Industry {
  if (/\b(health ?care|medical|clinical|hospital|patient)\b/i.test(niche))
    return "healthcare";
  if (
    /\b(finance|financial|banking|fintech|investment|insurance)\b/i.test(niche)
  )
    return "finance";
  if (/\b(software|saas|developer tools|devtools)\b/i.test(niche))
    return "software";
  return "general";
}

function initialFields(profile: IndustryProfile) {
  return {
    audience: profile.audience,
    voice: profile.voice,
    claimsToVerify: profile.claimsToVerify.join("\n"),
    avoid: profile.avoid.join("\n"),
  };
}

const phrases = (value: string) =>
  value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

export function IndustryProfileEditor({
  workspaceId,
  niche,
}: {
  workspaceId: string;
  niche: string;
}) {
  const session = useIndustryProfile(workspaceId);
  if (!session) return null;
  return (
    <ProfilePanel
      key={session.key}
      session={session}
      suggested={starter(niche)}
    />
  );
}

function ProfilePanel({
  session,
  suggested,
}: {
  session: NonNullable<ReturnType<typeof useIndustryProfile>>;
  suggested: Industry;
}) {
  const [open, setOpen] = useState(false);
  const active = session.selection;
  return (
    <section className="brand-group" aria-label="Industry profile">
      <h2 className="label">Industry profile</h2>
      <div className="form-panel" style={{ display: "grid", gap: 12 }}>
        <p>
          {active
            ? `${labels[active.industry]} guidance is active in Studio.`
            : `Start with ${labels[suggested]} guidance or choose another industry.`}{" "}
          These optional suggestions stay in this tab until reload, sign-out or
          a workspace change. Your saved Brand facts and rules stay unchanged.
        </p>
        {open ? (
          <ProfileForm
            session={session}
            suggested={suggested}
            close={() => setOpen(false)}
          />
        ) : (
          <div className="inline">
            <Button onClick={() => setOpen(true)}>
              {active ? "Edit industry profile" : "Review industry profile"}
            </Button>
            {active && (
              <>
                <Button href="/studio/create">Open Studio</Button>
                <Button onClick={() => session.apply(null)}>
                  Clear industry profile
                </Button>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function ProfileForm({
  session,
  suggested,
  close,
}: {
  session: NonNullable<ReturnType<typeof useIndustryProfile>>;
  suggested: Industry;
  close(): void;
}) {
  const active = session.selection;
  const [industry, setIndustry] = useState(active?.industry ?? suggested);
  // Preserve edits when comparing starters. The two user lists apply to
  // every industry and are never populated from workspace data.
  const [edits, setEdits] = useState<
    Partial<Record<Industry, ReturnType<typeof initialFields>>>
  >(() => (active ? { [active.industry]: initialFields(active.profile) } : {}));
  const [privateTerms, setPrivate] = useState(
    active?.profile.privateTerms.join("\n") ?? "",
  );
  const [competitors, setCompetitors] = useState(
    active?.profile.competitors.join("\n") ?? "",
  );
  const fields = edits[industry] ?? initialFields(suggestProfile(industry));
  function change(field: keyof typeof fields, value: string) {
    setEdits({ ...edits, [industry]: { ...fields, [field]: value } });
  }
  const result = industryProfile.safeParse({
    ...fields,
    claimsToVerify: phrases(fields.claimsToVerify),
    avoid: phrases(fields.avoid),
    privateTerms: phrases(privateTerms),
    competitors: phrases(competitors),
  });
  return (
    <>
      <label>
        Industry
        <select
          value={industry}
          onChange={(e) => setIndustry(e.target.value as Industry)}
        >
          {Object.entries(labels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Suggested audience
        <input
          value={fields.audience}
          maxLength={160}
          onChange={(e) => change("audience", e.target.value)}
        />
      </label>
      <label>
        Voice guidance
        <input
          value={fields.voice}
          maxLength={160}
          onChange={(e) => change("voice", e.target.value)}
        />
      </label>
      <p>
        Enter one phrase per line, up to 40 per list and 160 characters each.
        Studio also checks common phrases and numbers. Keep secrets out of
        drafts.
      </p>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,240px),1fr))",
          gap: 12,
        }}
      >
        <label>
          Claims to verify
          <textarea
            rows={3}
            value={fields.claimsToVerify}
            onChange={(e) => change("claimsToVerify", e.target.value)}
          />
        </label>
        <label>
          Tone to avoid
          <textarea
            rows={3}
            value={fields.avoid}
            onChange={(e) => change("avoid", e.target.value)}
          />
        </label>
        <label>
          Private terms
          <textarea
            autoComplete="off"
            spellCheck={false}
            rows={3}
            value={privateTerms}
            onChange={(e) => setPrivate(e.target.value)}
          />
        </label>
        <label>
          Competitor names
          <textarea
            rows={3}
            value={competitors}
            onChange={(e) => setCompetitors(e.target.value)}
          />
        </label>
      </div>
      {!result.success && (
        <p role="alert">
          Include an audience and voice and check the length and number of
          phrases in each list.
        </p>
      )}
      <div className="inline">
        <Button
          className="dark"
          disabled={!result.success}
          onClick={() => {
            if (!result.success) return;
            session.apply({ industry, profile: result.data });
            close();
          }}
        >
          Use in Studio
        </Button>
        <Button onClick={close}>Cancel profile edits</Button>
      </div>
    </>
  );
}
