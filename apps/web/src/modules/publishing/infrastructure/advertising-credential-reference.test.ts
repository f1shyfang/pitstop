import { describe, expect, it } from "vitest";
import { createAdvertisingCredentialReference } from "./advertising-credential-reference";

describe("Advertising credential reference facade", () => {
  it("exports only scoped revoke and sanitized status operations", () => {
    const facade = createAdvertisingCredentialReference({
      keyring: { getKey: async () => null },
    });

    expect(Object.keys(facade).sort()).toEqual(["revoke", "status"]);
  });

  it("rejects malformed references before opening the supplied transaction", async () => {
    const facade = createAdvertisingCredentialReference({
      keyring: { getKey: async () => null },
    });
    const input = {
      tx: {} as never,
      actor: { userId: "00000000-0000-4000-8000-000000000001" } as never,
      workspaceId: "00000000-0000-4000-8000-000000000002",
      credentialRef: "not-a-credential-reference",
    };

    await expect(facade.status(input)).rejects.toMatchObject({
      code: "CREDENTIAL_INVALID",
    });
    await expect(facade.revoke(input)).rejects.toMatchObject({
      code: "CREDENTIAL_INVALID",
    });
  });
});
