import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  openPilotStartResponse,
  sealPilotStartResponse,
} from "./pilot-oauth-cryptography";

describe("encrypted permanent pilot OAuth start response", () => {
  const retained = randomBytes(32);
  const keyring = {
    getKey: async (id: string) => (id === "retained" ? retained : null),
  };
  const binding = {
    workspaceId: randomUUID(),
    actorId: randomUUID(),
    flowId: randomUUID(),
    provider: "youtube" as const,
    sessionHash: "a".repeat(64),
  };
  const response = {
    authorizationUrl:
      "https://accounts.google.com/o/oauth2/v2/auth?state=private-original-state",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    flowId: binding.flowId,
    revision: "1" as const,
  };
  it("authenticates and replays the exact original URL using a retained key", async () => {
    const sealed = await sealPilotStartResponse(
      keyring,
      "retained",
      binding,
      response,
    );
    expect(sealed.includes(Buffer.from("private-original-state"))).toBe(false);
    expect(
      await openPilotStartResponse(keyring, "retained", binding, sealed),
    ).toEqual(response);
  });
  it("rejects tenant, actor, flow, provider and session substitution", async () => {
    const sealed = await sealPilotStartResponse(
      keyring,
      "retained",
      binding,
      response,
    );
    for (const mutation of [
      { workspaceId: randomUUID() },
      { actorId: randomUUID() },
      { flowId: randomUUID() },
      { provider: "tiktok" as const },
      { sessionHash: "b".repeat(64) },
    ]) {
      await expect(
        openPilotStartResponse(
          keyring,
          "retained",
          { ...binding, ...mutation },
          sealed,
        ),
      ).rejects.toThrow("cannot be decrypted");
    }
  });
  it("fails closed for missing retained key, ciphertext corruption and untrusted authorization destination", async () => {
    const sealed = await sealPilotStartResponse(
      keyring,
      "retained",
      binding,
      response,
    );
    await expect(
      openPilotStartResponse(keyring, "missing", binding, sealed),
    ).rejects.toThrow("cannot be decrypted");
    sealed[sealed.length - 1] ^= 1;
    await expect(
      openPilotStartResponse(keyring, "retained", binding, sealed),
    ).rejects.toThrow("cannot be decrypted");
    await expect(
      sealPilotStartResponse(keyring, "retained", binding, {
        ...response,
        authorizationUrl: "https://example.com/steal",
      }),
    ).rejects.toThrow("cannot be decrypted");
  });
});
