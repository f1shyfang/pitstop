const productHeads = [
  "app",
  "apps",
  "application",
  "applications",
  "checker",
  "checkers",
  "cli",
  "editor",
  "editors",
  "generator",
  "generators",
  "platform",
  "platforms",
  "product",
  "products",
  "saas",
  "sdk",
  "sdks",
  "service",
  "services",
  "software",
  "solution",
  "solutions",
  "system",
  "systems",
  "tool",
  "tools",
  "toolchain",
  "toolchains",
  "tooling",
] as const;

const phraseBoundaries = [
  "about",
  "after",
  "although",
  "am",
  "and",
  "are",
  "as",
  "at",
  "be",
  "because",
  "been",
  "before",
  "being",
  "but",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "during",
  "evaluate",
  "evaluated",
  "evaluates",
  "found",
  "for",
  "from",
  "gave",
  "give",
  "gives",
  "had",
  "has",
  "have",
  "help",
  "helped",
  "helps",
  "i",
  "if",
  "in",
  "include",
  "included",
  "includes",
  "is",
  "it",
  "let",
  "lets",
  "likely",
  "made",
  "make",
  "makes",
  "may",
  "measure",
  "measured",
  "measures",
  "might",
  "of",
  "offer",
  "offered",
  "offers",
  "on",
  "or",
  "probably",
  "processed",
  "ran",
  "reduce",
  "reduced",
  "reduces",
  "reviewed",
  "run",
  "runs",
  "saw",
  "seems",
  "should",
  "show",
  "showed",
  "shows",
  "so",
  "still",
  "support",
  "supported",
  "supports",
  "tested",
  "that",
  "themselves",
  "then",
  "they",
  "though",
  "to",
  "used",
  "uses",
  "using",
  "was",
  "we",
  "were",
  "when",
  "where",
  "which",
  "while",
  "will",
  "with",
  "without",
  "work",
  "worked",
  "works",
  "would",
  "you",
] as const;

const proofHeads = [
  "benchmark",
  "benchmarks",
  "data",
  "experiment",
  "experiments",
  "machine",
  "machines",
  "method",
  "methods",
  "methodology",
  "pilot",
  "pilots",
  "report",
  "reports",
  "results",
  "study",
  "studies",
  "team",
  "teams",
  "test",
  "tests",
  "warehouse",
  "warehouses",
] as const;

/** A generated-copy restriction, not a semantic ownership or grounding verdict. */
export const generatedProductPossessivePolicy = Object.freeze({
  version: "outbound-generated-product-possessive-v1",
  determiners: ["my", "our"] as const,
  productHeads,
  phraseBoundaries,
  proofHeads,
  maxNounPhraseTokens: 9,
  tokenGaps: "whitespace-only-including-line-wraps",
  offerHead: "last-word-of-initial-noun-phrase-excluding-proof-heads",
  normalization: "NFKC-lowercase-curly-apostrophe-and-hyphen-folding",
  scope:
    "bounded-English-possessive-noun-phrases-only-not-all-ownership-claims",
  ownershipEvidence:
    "generated-product-possessives-rejected-even-if-supported-use-neutral-copy",
  qualifiedProof:
    "first-person-proof-is-not-globally-banned-phrases-stop-at-clauses",
});

const heads = new Set<string>(productHeads);
const boundaries = new Set<string>(phraseBoundaries);
const proofs = new Set<string>(proofHeads);

function normalize(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("’", "'")
    .replace(/[‐‑‒]/gu, "-");
}

function words(text: string) {
  return [...text.matchAll(/[\p{L}\p{N}]+(?:[-'][\p{L}\p{N}]+)*/gu)];
}

function head(word: string) {
  return word.replace(/'s$/u, "").split("-").at(-1) ?? word;
}

function offerHead(offer: string) {
  let last: string | undefined;
  for (const token of words(normalize(offer))) {
    if (boundaries.has(token[0])) break;
    if (!["a", "an", "the"].includes(token[0])) last = head(token[0]);
  }
  return last && !proofs.has(last) ? last : undefined;
}

/** Does not repair text, inspect hidden evidence, or authorize any provider call. */
export function hasGeneratedProductPossessive(text: string, offer: string) {
  const normalizedText = normalize(text);
  const tokens = words(normalizedText);
  const specificHead = offerHead(offer);
  for (let index = 0; index < tokens.length; index += 1) {
    const determiner = tokens[index];
    if (!determiner || !["my", "our"].includes(determiner[0])) continue;
    let phraseHead: string | undefined;
    for (
      let next = index + 1;
      next < tokens.length &&
      next <= index + generatedProductPossessivePolicy.maxNounPhraseTokens;
      next += 1
    ) {
      const token = tokens[next];
      const previous = tokens[next - 1];
      if (!token || !previous) break;
      const gap = normalizedText.slice(
        previous.index + previous[0].length,
        token.index,
      );
      if (!/^\s+$/u.test(gap) || boundaries.has(token[0])) break;
      phraseHead = head(token[0]);
      // An explicit second possessive already attributes the product itself.
      if (
        token[0].endsWith("'s") &&
        (heads.has(phraseHead) || phraseHead === specificHead)
      )
        return true;
    }
    if (phraseHead && (heads.has(phraseHead) || phraseHead === specificHead))
      return true;
  }
  return false;
}
