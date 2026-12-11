import { describe, expect, it } from "vitest";
import { hasGeneratedProductPossessive } from "./product-possessive-policy";

describe("generated product possessive policy", () => {
  it.each([
    ["May I share my scheduling software I offer?", "scheduling software"],
    [
      "My\ninterview scheduling software might be relevant.",
      "interview scheduling software",
    ],
    [
      "I thought my shift handover checklist software might be relevant.",
      "shift handover checklist software",
    ],
    [
      "May I share an example of my interview scheduling software?",
      "interview scheduling software",
    ],
    [
      "Here is our new local-first CLI.",
      "a local-first CLI for reviewing plans",
    ],
    [
      "Would our next-generation incident timeline annotation app be relevant?",
      "incident timeline software",
    ],
    [
      "I offer my own carefully scoped deployment review tool.",
      "deployment review tool",
    ],
    ["Our company's software might be useful.", "software"],
    ["Could I show my deployment checklist?", "a deployment checklist"],
    ["My software's example is short.", "software"],
    [
      "OUR interview-scheduling SOFTWARE might be relevant.",
      "interview scheduling software",
    ],
  ])("rejects a generated product possessive: %s", (text, offer) => {
    expect(hasGeneratedProductPossessive(text, offer)).toBe(true);
  });

  it.each([
    "I offer shift handover checklist software. May I share an example?",
    "May I share an example of the interview scheduling software I offer?",
    "Our internal pilot reduced the median review time from 40 to 25 minutes across 12 reports.",
    "In our benchmark, the software ran on the documented test machine.",
    "Our internal pilot used the software across 12 reports.",
    "Our internal pilot evaluated software.",
    "Our internal pilot measured software startup time.",
    "Our benchmark found software differences on the documented test machine.",
    "Our internal pilot saw software differences across 12 reports.",
    "Our internal pilot\nreduced review time; the software is a separate offer.",
    "Our test machine ran the software for the benchmark.",
    "Our warehouse processes 300 reports; the software is a separate offer.",
    "Our team is responsible for release reviews. I offer SDK tooling.",
    "Our software team works on release reviews.",
    "I can share my methodology for the internal pilot.",
    "Our internal pilot. The software is available as an example.",
    "Our internal pilot, the benchmark report and a software overview are separate artifacts.",
  ])(
    "keeps qualified proof or neutral product references intact: %s",
    (text) => {
      expect(
        hasGeneratedProductPossessive(
          text,
          "shift handover checklist software",
        ),
      ).toBe(false);
    },
  );

  it("treats confirmed product ownership as a neutral generated-copy restriction", () => {
    expect(
      hasGeneratedProductPossessive("Our software is available.", "software"),
    ).toBe(true);
    expect(hasGeneratedProductPossessive("I offer software.", "software")).toBe(
      false,
    );
  });
});
