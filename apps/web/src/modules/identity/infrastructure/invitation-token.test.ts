import { afterEach, describe, expect, it } from "vitest";
import {
  createInvitationToken,
  verifyInvitationToken,
} from "./invitation-token";

const oldKeys = process.env.INVITATION_SIGNING_KEYS,
  oldId = process.env.INVITATION_ACTIVE_KEY_ID;
afterEach(() => {
  if (oldKeys === undefined) delete process.env.INVITATION_SIGNING_KEYS;
  else process.env.INVITATION_SIGNING_KEYS = oldKeys;
  if (oldId === undefined) delete process.env.INVITATION_ACTIVE_KEY_ID;
  else process.env.INVITATION_ACTIVE_KEY_ID = oldId;
});
describe("invitation capability tokens", () => {
  it("signs and verifies a bounded token against stored digest and nonce", () => {
    process.env.INVITATION_SIGNING_KEYS = JSON.stringify({
      test: Buffer.alloc(32, 9).toString("base64url"),
    });
    process.env.INVITATION_ACTIVE_KEY_ID = "test";
    const invitationId = "0eebb2af-95bb-4cc4-b79d-8cc3303a17c2";
    const created = createInvitationToken(invitationId);
    expect(
      verifyInvitationToken(
        created.token,
        invitationId,
        created.keyId,
        created.nonce,
        created.tokenHash,
      ),
    ).toBe(true);
    expect(
      verifyInvitationToken(
        created.token,
        invitationId,
        created.keyId,
        "wrong",
        created.tokenHash,
      ),
    ).toBe(false);
    expect(
      verifyInvitationToken(
        created.token,
        invitationId,
        created.keyId,
        created.nonce,
        "0".repeat(64),
      ),
    ).toBe(false);
    expect(
      verifyInvitationToken(
        `${created.token}x`,
        invitationId,
        created.keyId,
        created.nonce,
        created.tokenHash,
      ),
    ).toBe(false);
  });
  it("rejects missing signing configuration", () => {
    delete process.env.INVITATION_SIGNING_KEYS;
    delete process.env.INVITATION_ACTIVE_KEY_ID;
    expect(() =>
      createInvitationToken("0eebb2af-95bb-4cc4-b79d-8cc3303a17c2"),
    ).toThrow();
  });
});
