import { expect, it } from "vitest";
import { captureLegacyCredentialPayload } from "./instagram-credential-codec";

it("captures an immutable closed legacy value without freezing or retaining caller-owned data", () => {
  const scopes = ["instagram_basic"],
    supplied = {
      accessToken: "original-page",
      refreshToken: null,
      scopes,
      expiresAt: null,
    };
  const captured = captureLegacyCredentialPayload(supplied);
  expect(Object.isFrozen(supplied)).toBe(false);
  expect(Object.isFrozen(scopes)).toBe(false);
  supplied.accessToken = "changed-page";
  scopes.push("ads_read");
  Object.assign(supplied, {
    instagramFacebookLogin: { userAccessToken: "untrusted-user" },
  });
  expect(captured).toEqual({
    accessToken: "original-page",
    refreshToken: null,
    scopes: ["instagram_basic"],
    expiresAt: null,
  });
  expect(Object.isFrozen(captured)).toBe(true);
  expect(Object.isFrozen(captured.scopes)).toBe(true);
  expect(captured).not.toHaveProperty("instagramFacebookLogin");
});
it("rejects payload and array-item accessors without running caller getters", () => {
  let reads = 0;
  const supplied = {
    accessToken: "page",
    refreshToken: null,
    scopes: ["instagram_basic"],
    expiresAt: null,
  };
  Object.defineProperty(supplied, "accessToken", {
    enumerable: true,
    get() {
      reads++;
      return "other-page";
    },
  });
  expect(() => captureLegacyCredentialPayload(supplied)).toThrow();
  expect(reads).toBe(0);
  const scopes = ["instagram_basic"];
  Object.defineProperty(scopes, "0", {
    enumerable: true,
    get() {
      reads++;
      return "ads_management";
    },
  });
  expect(() =>
    captureLegacyCredentialPayload({
      accessToken: "page",
      refreshToken: null,
      scopes,
      expiresAt: null,
    }),
  ).toThrow();
  expect(reads).toBe(0);
});
