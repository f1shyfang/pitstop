import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  type ProviderFetchClaims,
  providerFetchRange,
} from "../application/provider-fetch-contract";
import {
  authorizeProviderFetchToken,
  closeProviderFetchAuthority,
  type ProviderFetchAuthority,
  readProviderFetchAuthority,
  sealProviderFetchToken,
} from "./provider-fetch-token";

function claims(): ProviderFetchClaims {
  const now = Date.now();
  return {
    protocol: "creative_provider_fetch_v1",
    provider: "tiktok_direct",
    workspaceId: "d8120764-e651-43ec-a4d6-0b4ed017689e",
    operationId: "28a78a6c-c118-4755-95f7-a771cb444d6a",
    phaseId: "e06b2684-abd8-4a0a-a8f4-0631c229ff7c",
    jobId: "3e4a598c-4a6d-481b-8d4e-d99f84f92686",
    jobFence: "3",
    placementId: "54fc251e-f3a6-4edc-8770-4b98624d60f7",
    placementRevision: 1,
    mediaId: "9883d797-5e68-400d-84e4-85d964818d71",
    assetVersion: "1",
    objectVersionDigest: "a".repeat(64),
    checksumSha256: "b".repeat(64),
    byteSize: 31,
    issuedAtMs: now,
    expiresAtMs: now + 900_000,
    origin: "https://controlled-owned.example",
    urlPropertyRevision: "c".repeat(64),
  };
}
describe("opaque original provider media grants", () => {
  it("encrypts private locators and binds retained original key/origin/phase/fence", async () => {
    const key = randomBytes(32),
      keyring = {
        getKey: async (id: string) => (id === "old.key-v1" ? key : null),
      },
      input = claims(),
      sealed = await sealProviderFetchToken(keyring, "old.key-v1", input);
    expect(sealed.token).not.toContain(input.workspaceId);
    expect(
      sealed.url.startsWith(input.origin + "/api/creative/provider-media?t="),
    ).toBe(true);
    const handle = await authorizeProviderFetchToken(
        keyring,
        sealed.token,
        input.origin,
      ),
      view = readProviderFetchAuthority(handle);
    expect(view.claims).toEqual(input);
    expect(view.tokenDigest).toBe(sealed.tokenDigest);
    expect(() => {
      view.claims.jobFence = "999";
    }).toThrow();
    expect(readProviderFetchAuthority(handle).claims.jobFence).toBe("3");
    expect(() =>
      readProviderFetchAuthority({ ...handle } as ProviderFetchAuthority),
    ).toThrow("Provider media authorization is unavailable.");
    await expect(
      authorizeProviderFetchToken(
        keyring,
        sealed.token,
        "https://foreign.example",
      ),
    ).rejects.toThrow();
    await expect(
      authorizeProviderFetchToken(
        { getKey: async () => null },
        sealed.token,
        input.origin,
      ),
    ).rejects.toThrow();
    closeProviderFetchAuthority(handle);
    expect(() => readProviderFetchAuthority(handle)).toThrow();
  });
  it("rejects tampered, expired or excessively long-lived grants", async () => {
    const key = randomBytes(32),
      keyring = { getKey: async () => key },
      input = claims(),
      sealed = await sealProviderFetchToken(keyring, "key", input);
    const parts = sealed.token.split("."),
      bytes = Buffer.from(parts[1] ?? "", "base64url");
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1;
    await expect(
      authorizeProviderFetchToken(
        keyring,
        parts[0] + "." + bytes.toString("base64url"),
        input.origin,
      ),
    ).rejects.toThrow();
    const expired = await sealProviderFetchToken(keyring, "key", {
      ...input,
      issuedAtMs: Date.now() - 1000,
      expiresAtMs: Date.now() - 1,
    });
    await expect(
      authorizeProviderFetchToken(keyring, expired.token, input.origin),
    ).rejects.toThrow();
    await expect(
      sealProviderFetchToken(keyring, "key", {
        ...input,
        expiresAtMs: input.issuedAtMs + 900_001,
      }),
    ).rejects.toThrow();
  });
  it("bounds single ranges against the actual approved object", () => {
    expect(providerFetchRange(null, 31)).toEqual({
      start: 0,
      endExclusive: 31,
      partial: false,
    });
    expect(providerFetchRange("bytes=1-9", 31)).toEqual({
      start: 1,
      endExclusive: 10,
      partial: true,
    });
    expect(providerFetchRange("bytes=1-", 31)).toEqual({
      start: 1,
      endExclusive: 31,
      partial: true,
    });
    for (const header of [
      "bytes=-1",
      "bytes=0-31",
      "bytes=31-",
      "bytes=9-1",
      "bytes=00-1",
      "bytes=0-1,2-3",
      "bytes=0-999999999999",
      "items=0-1",
    ])
      expect(() => providerFetchRange(header, 31)).toThrow(
        "provider_fetch_range_invalid",
      );
  });
});
