import { describe, expect, it } from "vitest";
import { parseResearchKeyring } from "./pilot-research-keyring";
import {
  researchRequestDigests,
  sourceResearchDigests,
} from "./pilot-research-plan";

const oldSecret = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString(
  "base64url",
);
const nextSecret = Buffer.alloc(32, 42).toString("base64url");
const encode = (active = oldSecret, retained: string[] = []) =>
  JSON.stringify({ active, retained });
describe("pure server research keyring configuration", () => {
  it("matches independently generated Python SHA256 over domain/NUL/exact secret UTF8", () => {
    const ring = parseResearchKeyring(encode());
    expect(ring.active.id).toBe(
      "5e0ac381d08ea1dace71e64bf7239a466f0f4956dd7eb4cc40b835c50031c532",
    );
    expect(ring.active.secret).toBe(oldSecret);
    expect(ring.active).toBe(ring.keys[0]);
    expect(Object.isFrozen(ring)).toBe(true);
    expect(Object.isFrozen(ring.keys)).toBe(true);
    expect(Object.isFrozen(ring.active)).toBe(true);
  });
  it("retains exact old request/command/scope commitments after active rotation", () => {
    const old = parseResearchKeyring(encode());
    const rotated = parseResearchKeyring(encode(nextSecret, [oldSecret]));
    expect(rotated.active.id).not.toBe(old.active.id);
    const retained = rotated.keys.find((key) => key.id === old.active.id);
    if (!retained) throw new Error("retained fixture key missing");
    expect(retained).toEqual(old.active);
    const request = researchRequestDigests(
      "request-key-00001",
      { type: "customer_sources", query: "coffee cafes" },
      old.active,
    );
    expect(
      researchRequestDigests(
        "request-key-00001",
        { type: "customer_sources", query: "coffee cafes" },
        retained,
      ),
    ).toEqual(request);
    expect(
      researchRequestDigests(
        "request-key-00001",
        { type: "customer_sources", query: "coffee cafes" },
        rotated.active,
      ).requestKeyDigest,
    ).not.toBe(request.requestKeyDigest);
    expect(
      sourceResearchDigests("customer_sources", "coffee cafes", retained),
    ).toEqual(
      sourceResearchDigests("customer_sources", "coffee cafes", old.active),
    );
    expect(
      parseResearchKeyring(encode(nextSecret)).keys.some(
        (key) => key.id === old.active.id,
      ),
    ).toBe(false);
  });
  it("accepts exact 32-key and 256-decoded-byte boundaries", () => {
    const keys = Array.from({ length: 32 }, (_, i) =>
      Buffer.alloc(256, i).toString("base64url"),
    );
    expect(
      parseResearchKeyring(encode(keys[0], keys.slice(1))).keys,
    ).toHaveLength(32);
  });
  it("accepts the exact configuration-byte ceiling without truncation", () => {
    const base = encode();
    expect(
      parseResearchKeyring(base + " ".repeat(16_384 - Buffer.byteLength(base)))
        .active.secret,
    ).toBe(oldSecret);
  });

  it.each([
    undefined,
    "",
    "not-json",
    "null",
    "[]",
    "{}",
    JSON.stringify({ active: oldSecret }),
    JSON.stringify({ active: oldSecret, retained: [], id: "operator-label" }),
    encode(oldSecret, [oldSecret]),
    encode(oldSecret, [nextSecret, nextSecret]),
    encode(Buffer.alloc(31).toString("base64url")),
    encode(Buffer.alloc(257).toString("base64url")),
    encode(`${oldSecret}=`),
    encode(` ${oldSecret}`),
    encode(`${oldSecret.slice(0, -1)}9`),
    encode(
      oldSecret,
      Array.from({ length: 32 }, (_, i) =>
        Buffer.alloc(32, i + 32).toString("base64url"),
      ),
    ),
    " ".repeat(16385) + encode(),
  ])(
    "rejects malformed/ambiguous/oversized configuration without partial retention",
    (value) => {
      expect(() => parseResearchKeyring(value)).toThrow(
        "research_keyring_unavailable",
      );
    },
  );
  it("never reflects supplied secret material in errors", () => {
    try {
      parseResearchKeyring(
        JSON.stringify({ active: "SYNTHETIC_SENSITIVE_VALUE", retained: [] }),
      );
      throw Error("expected rejection");
    } catch (error) {
      expect((error as Error).message).toBe("research_keyring_unavailable");
    }
  });
});
