import { z } from "zod";

const phrase = z.string().trim().min(1).max(160);
const terms = z.array(phrase).max(40);
export const industryProfile = z.strictObject({
  audience: phrase,
  voice: phrase,
  claimsToVerify: terms,
  privateTerms: terms,
  competitors: terms,
  avoid: terms,
});
export type IndustryProfile = z.infer<typeof industryProfile>;

const defaults = {
  software: {
    audience: "Engineering leads evaluating a new tool",
    voice: "Explain trade-offs with specific examples.",
    claimsToVerify: ["zero downtime", "unhackable"],
    avoid: ["trivial", "obviously"],
  },
  healthcare: {
    audience: "Clinical and care operations teams",
    voice: "Use cautious, patient-centred language.",
    claimsToVerify: ["cures", "clinically proven", "risk-free"],
    avoid: ["miracle", "no-brainer"],
  },
  finance: {
    audience: "Finance and risk teams",
    voice: "State assumptions and limitations in plain language.",
    claimsToVerify: ["guaranteed return", "risk-free"],
    avoid: ["get rich", "can't lose"],
  },
  general: {
    audience: "Prospective customers",
    voice: "Describe the benefit directly and respectfully.",
    claimsToVerify: [],
    avoid: [],
  },
};

// A suggestion is a fresh, editable draft. Never infer approved Brand facts.
export function suggestProfile(
  industry: keyof typeof defaults,
  edits: Partial<IndustryProfile> = {},
) {
  return industryProfile.parse({
    ...defaults[industry],
    privateTerms: [],
    competitors: [],
    ...edits,
  });
}

type Advice = {
  kind: "evidence" | "confidentiality" | "competitor" | "tone";
  start: number;
  end: number;
  question: string;
};

// Local editor offsets only. Findings carry no copy or private terms.
export function reviewCopy(copy: string, draft: IndustryProfile): Advice[] {
  const profile = industryProfile.parse(draft);
  const advice: Advice[] = [];
  function flag(kind: Advice["kind"], question: string, pattern: RegExp) {
    for (const match of copy.matchAll(pattern)) {
      advice.push({
        kind,
        question,
        start: match.index,
        end: match.index + match[0].length,
      });
    }
  }
  function literals(values: string[]) {
    // Prefer the complete configured phrase over a shorter built-in prefix.
    return [...values]
      .sort((a, b) => b.length - a.length)
      .map((value) => value.replace(/[.*+?^$()|[\]\\]/g, "\\$&"))
      .join("|");
  }
  function words(values: string[]) {
    return new RegExp(
      String.raw`(?<![\p{L}\p{N}_])(?:${literals(values)})(?![\p{L}\p{N}_])`,
      "giu",
    );
  }
  const proof = "Which approved source supports this claim and its scope?";
  flag(
    "evidence",
    proof,
    words(["guaranteed", "the best", ...profile.claimsToVerify]),
  );
  flag("evidence", proof, /\b\d+(?:\.\d+)?\s*(?:%|[x×](?![\p{L}\p{N}_]))/giu);
  flag(
    "confidentiality",
    "Is this detail cleared for public use?",
    words([
      "under NDA",
      "internal only",
      "confidential",
      ...profile.privateTerms,
    ]),
  );
  flag(
    "tone",
    "Does this phrasing respect the intended audience?",
    words(["idiot", "stupid", ...profile.avoid]),
  );
  if (profile.competitors.length) {
    const name = words(profile.competitors).source;
    const insult = words(["garbage", "a scam", "useless", "a joke"]).source;
    const gap = "[^.!?\\n]{0,48}?";
    flag(
      "competitor",
      "Can you compare a specific capability without disparaging a competitor?",
      new RegExp(`${name}${gap}${insult}|${insult}${gap}${name}`, "giu"),
    );
  }
  return advice.sort((a, b) => a.start - b.start);
}
