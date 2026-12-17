import { expect, it } from "vitest";
import { erasureTokens, parseErasureKeyring } from "./erasure";

const a = Buffer.alloc(32, 11).toString("base64url"),
  b = Buffer.alloc(32, 22).toString("base64url");
const content = {
  provider: "tavily",
  providerVersion: "search",
  externalId: "stable-id",
  excerpt: "Known private content",
  referenceUrl: "https://EXAMPLE.test:443/source#fragment",
  payload: { publishedDate: "2026-01-01" },
};
it("keeps stable identity across adapter versions and content/URL across manual/provider paths", () => {
  const key = parseErasureKeyring(
    JSON.stringify({ active: a, retained: [] }),
  ).active;
  const first = erasureTokens("workspace-a", content, key);
  const changed = erasureTokens(
    "workspace-a",
    { ...content, providerVersion: "search-v2" },
    key,
  );
  expect(changed.find((t) => t.kind === "external_id")?.digest).toBe(
    first.find((t) => t.kind === "external_id")?.digest,
  );
  const manual = erasureTokens(
    "workspace-a",
    { ...content, provider: null, providerVersion: null, externalId: null },
    key,
  );
  expect(manual.map((t) => t.digest)).toEqual(
    first.filter((t) => t.kind !== "external_id").map((t) => t.digest),
  );
  expect(
    erasureTokens("workspace-b", content, key).some((t) =>
      first.some((old) => old.digest === t.digest),
    ),
  ).toBe(false);
});
it("retains dedicated old keys on rotation without borrowing research key IDs", () => {
  const old = parseErasureKeyring(JSON.stringify({ active: a, retained: [] }));
  const rotated = parseErasureKeyring(
    JSON.stringify({ active: b, retained: [a] }),
  );
  expect(rotated.keys[1].id).toBe(old.active.id);
  expect(erasureTokens("workspace", content, rotated.keys[1])).toEqual(
    erasureTokens("workspace", content, old.active),
  );
  expect(rotated.active.id).not.toBe(old.active.id);
});
it("fails closed on missing, duplicate, malformed or oversized key material", () => {
  for (const config of [
    undefined,
    "{}",
    JSON.stringify({ active: a, retained: [a] }),
    JSON.stringify({ active: "bad", retained: [] }),
    "x".repeat(16385),
  ])
    expect(() => parseErasureKeyring(config)).toThrow(
      "erasure_keyring_unavailable",
    );
});

it("preserves existing identities and binds the complete private observation without matching unrelated excerpts", () => {
  const key = parseErasureKeyring(
    JSON.stringify({ active: a, retained: [] }),
  ).active;
  const input = {
    provider: null,
    providerVersion: null,
    externalId: null,
    referenceUrl: null,
    payload: null,
    excerpt: "Small local sample",
  };
  const window = {
    windowStart: "2026-01-01T00:00:00.000Z",
    windowEnd: "2026-01-02T00:00:00.000Z",
    limitations: "One day only",
  };
  const tokens = (fields: Partial<typeof window & typeof input>) =>
    erasureTokens("workspace", { ...input, ...fields }, key);
  const old = tokens({});
  const current = tokens(window);
  expect(current.map((t) => t.kind)).toEqual(["excerpt", "content", "content"]);
  expect(current.slice(0, -1)).toEqual(old);
  expect(current.at(-1)).not.toEqual(
    tokens({ ...window, limitations: "One afternoon only" }).at(-1),
  );
  const other = tokens({ ...window, excerpt: "Unrelated independent finding" });
  expect(
    other.some((t) => current.some((found) => t.digest === found.digest)),
  ).toBe(false);
  expect(JSON.stringify(current)).not.toContain(window.limitations);
});
