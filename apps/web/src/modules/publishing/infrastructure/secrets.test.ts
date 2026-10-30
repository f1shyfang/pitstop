import { describe, expect, it } from "vitest";
import type { AppTx } from "@/lib/db";
import { createCredentialVault, createDurableCredentialVault } from "./secrets";

const key = new Uint8Array(32).fill(11);
const keyring = {
  getKey: async (keyId: string) => (keyId === "key-v1" ? key : null),
};
const binding = {
  workspaceId: "workspace-1",
  accountId: "account-1",
  provider: "tiktok",
  keyId: "key-v1",
};
const payload = {
  accessToken: "access-secret",
  refreshToken: "refresh-secret",
  scopes: ["video.publish"],
  expiresAt: "2026-10-25T01:00:00.000Z",
};

describe("credential vault", () => {
  it("accepts PostgreSQL-valid UUID credential references independent of RFC version bits", async () => {
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => [] }),
        }),
      }),
    } as unknown as AppTx;
    const durable = createDurableCredentialVault(keyring);
    const durableBinding = {
      workspaceId: "00000000-0000-4000-8000-000000000001",
      provider: "meta",
      purpose: "advertising" as const,
      subjectRef: "meta-user-00000000-0000-4000-8000-000000000001",
    };
    const zeroUuid = "00000000-0000-0000-0000-000000000000";

    await expect(
      durable.load(tx, durableBinding, zeroUuid, {
        actorUserId: null,
        actorKind: "system",
      }),
    ).resolves.toBeNull();
    await expect(
      durable.rotate(tx, durableBinding, zeroUuid, 1, {
        actorUserId: null,
        actorKind: "system",
      }),
    ).rejects.toMatchObject({ code: "CREDENTIAL_CONFLICT" });
  });

  it("seals credentials with workspace/account/provider AAD and recovers them", async () => {
    const vault = createCredentialVault(keyring);
    const sealed = await vault.seal(binding, payload);
    expect(
      Buffer.from(sealed.ciphertext).includes(Buffer.from(payload.accessToken)),
    ).toBe(false);
    await expect(vault.open(binding, sealed)).resolves.toEqual(payload);
    await expect(
      vault.open({ ...binding, workspaceId: "workspace-2" }, sealed),
    ).rejects.toThrow();
    await expect(
      vault.open({ ...binding, accountId: "account-2" }, sealed),
    ).rejects.toThrow();
  });

  it("rejects modified ciphertext and missing key identifiers", async () => {
    const vault = createCredentialVault(keyring);
    const sealed = await vault.seal(binding, payload);
    const ciphertext = new Uint8Array(sealed.ciphertext);
    ciphertext[0] = (ciphertext[0] ?? 0) ^ 1;
    await expect(
      vault.open(binding, { ...sealed, ciphertext }),
    ).rejects.toThrow();
    await expect(
      createCredentialVault({ getKey: async () => null }).seal(
        binding,
        payload,
      ),
    ).rejects.toThrow(/key is unavailable/);
  });

  it("validates strict runtime shape and redacts injected keyring failures", async () => {
    const vault = createCredentialVault(keyring);
    await expect(
      vault.seal(binding, { ...payload, accessToken: 1 } as never),
    ).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    await expect(
      vault.seal(binding, { ...payload, scopes: ["x".repeat(257)] }),
    ).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    await expect(
      vault.seal({ ...binding, keyId: "unsafe key" }, payload),
    ).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    await expect(
      vault.seal(binding, { ...payload, expiresAt: "not-a-date" }),
    ).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    await expect(
      vault.seal(binding, {
        accessToken: "\u0000".repeat(10_910),
        refreshToken: null,
        scopes: [],
        expiresAt: null,
      }),
    ).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    await expect(
      vault.seal({ ...binding, keyId: "unsafe key" }, payload),
    ).rejects.toThrow(/key identifier is invalid/);
    const throwingVault = createCredentialVault({
      getKey: async () => {
        throw new Error("leaked secret-sentinel diagnostic");
      },
    });
    let error: unknown;
    try {
      await throwingVault.seal(binding, payload);
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({ code: "CREDENTIAL_KEY_UNAVAILABLE" });
    expect(error).not.toHaveProperty("cause");
    expect(String(error)).not.toContain("secret-sentinel");
  });
});
