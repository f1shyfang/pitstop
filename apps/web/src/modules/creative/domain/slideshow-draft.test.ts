import { describe, expect, it } from "vitest";
import { createVariantSchema } from "./contracts";
import { slideCompositionSchema } from "./slideshow-draft";

const id = (n: number) =>
  `ab000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ref = (n: number) => ({ assetId: id(n), version: 2 });
const command = (n = 2) => {
  const members = Array.from({ length: n }, (_, i) => ref(i + 1));
  return {
    input: {
      formatKey: "slideshow",
      modeKey: "slideshow",
      sets: [{ setId: id(999), version: 3, members }],
      slideComposition: {
        version: 1,
        slides: members
          .toReversed()
          .map((media) => ({ media, text: "Exact text\r\n\t日本語" })),
      },
    },
  };
};
describe("versioned slideshow draft command", () => {
  it("accepts 50 ordered exact selected images and preserves editable text", () => {
    const value = command(50);
    expect(createVariantSchema.parse(value)).toEqual(value);
  });
  it("rejects 51 slides without truncating the selected set", () =>
    expect(createVariantSchema.safeParse(command(51)).success).toBe(false));
  it("keeps a legacy 100-member set and genuinely blank drafts when composition is omitted", () => {
    const value = command(100);
    const { slideComposition: _, ...input } = value.input;
    expect(createVariantSchema.safeParse({ input }).success).toBe(true);
    expect(createVariantSchema.safeParse({ input: {} }).success).toBe(true);
    expect(
      createVariantSchema.safeParse({
        input: {
          formatKey: "slideshow",
          modeKey: "slideshow",
          slideComposition: { version: 1, slides: [] },
        },
      }).success,
    ).toBe(true);
  });
  it.each([
    (x: ReturnType<typeof command>) => ({
      ...x.input.slideComposition,
      version: 2,
    }),
    (x: ReturnType<typeof command>) => ({
      ...x.input.slideComposition,
      provider: "guess",
    }),
    (x: ReturnType<typeof command>) => ({
      ...x.input.slideComposition,
      slides: [
        { ...x.input.slideComposition.slides[0], duration: 10 },
        x.input.slideComposition.slides[1],
      ],
    }),
    (x: ReturnType<typeof command>) => ({
      ...x.input.slideComposition,
      slides: [
        { media: { ...ref(2), url: "https://private.invalid" }, text: "Text" },
        { media: ref(1), text: "Text" },
      ],
    }),
    (x: ReturnType<typeof command>) => ({
      ...x.input.slideComposition,
      slides: [
        { media: ref(2), text: "bad\u0000text" },
        { media: ref(1), text: "Text" },
      ],
    }),
    (x: ReturnType<typeof command>) => ({
      ...x.input.slideComposition,
      slides: [
        { media: ref(2), text: "bad\u0085text" },
        { media: ref(1), text: "Text" },
      ],
    }),
    (x: ReturnType<typeof command>) => ({
      ...x.input.slideComposition,
      slides: [
        { media: ref(2), text: "x".repeat(5001) },
        { media: ref(1), text: "Text" },
      ],
    }),
  ])("rejects strict metadata or invalid plain text case %#", (change) => {
    const value = command();
    expect(
      createVariantSchema.safeParse({
        input: { ...value.input, slideComposition: change(value) },
      }).success,
    ).toBe(false);
  });
  it.each(
    [
      [],
      [{ media: ref(1), text: "Only one" }],
      [
        { media: ref(1), text: "Duplicate" },
        { media: ref(1), text: "Duplicate" },
      ],
      [
        { media: ref(1), text: "One" },
        { media: ref(99), text: "Unbound" },
      ],
      [
        { media: ref(1), text: "One" },
        { media: { ...ref(2), version: 3 }, text: "Wrong version" },
      ],
    ].map((slides) => ({ slides })),
  )(
    "requires exact one-to-one selected media for sequence %#",
    ({ slides }) => {
      expect(
        slideCompositionSchema.safeParse({ version: 1, slides }).success,
      ).toBe(true);
      const value = command();
      expect(
        createVariantSchema.safeParse({
          input: { ...value.input, slideComposition: { version: 1, slides } },
        }).success,
      ).toBe(false);
    },
  );
  it.each(["ai", "wall-of-text", "custom"])(
    "does not admit a composition for %s input",
    (formatKey) => {
      const value = command();
      expect(
        createVariantSchema.safeParse({
          input: { ...value.input, formatKey, modeKey: "image" },
        }).success,
      ).toBe(false);
    },
  );
});

it("preserves valid supplementary Unicode and rejects unpaired surrogates before JSONB storage", () => {
  const value = command();
  value.input.slideComposition.slides[0].text = "A real card 👋";
  expect(createVariantSchema.parse(value)).toEqual(value);
  value.input.slideComposition.slides[0].text = "Invalid \ud800";
  expect(createVariantSchema.safeParse(value).success).toBe(false);
});

it("binds a single ordered sequence across direct media and complete set members", () => {
  const value = command();
  const members = value.input.sets[0].members;
  const input = {
    ...value.input,
    media: [members[0]],
    sets: [{ ...value.input.sets[0], members: [members[1]] }],
  };
  expect(createVariantSchema.parse({ input }).input.slideComposition).toEqual(
    value.input.slideComposition,
  );
});
