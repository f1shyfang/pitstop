import { describe, expect, it } from "vitest";
import { createR2PrivateMediaStorageFromEnv } from "./r2-private-storage";

describe("project private media composition", () => {
  it("does not fall back to AWS credentials or a bucket", () => {
    expect(
      createR2PrivateMediaStorageFromEnv({
        NODE_ENV: "test",
        AWS_ACCESS_KEY_ID: "unused-test-key",
        AWS_SECRET_ACCESS_KEY: "unused-test-secret",
        AWS_REGION: "us-east-1",
        CREATIVE_MEDIA_S3_BUCKET: "unused-test-bucket",
        CREATIVE_MEDIA_SESSION_SECRET: "x".repeat(32),
      }),
    ).toBeNull();
  });

  it("rejects an explicit AWS storage selection", () => {
    expect(() =>
      createR2PrivateMediaStorageFromEnv({
        NODE_ENV: "test",
        CREATIVE_MEDIA_STORAGE_PROVIDER: "s3",
      }),
    ).toThrow("Creative media storage must use Cloudflare R2.");
  });

  it("issues private reads only for the configured Cloudflare account", async () => {
    const workspaceId = "52da530c-dceb-4c0b-9cb4-07aeb67f6875";
    const objectKey = `creative/private/${workspaceId}/objects/test-image`;
    const accountId = "a".repeat(32);
    const storage = createR2PrivateMediaStorageFromEnv({
      NODE_ENV: "test",
      CREATIVE_MEDIA_R2_ACCOUNT_ID: accountId,
      CREATIVE_MEDIA_R2_BUCKET: "development-only-test-bucket",
      CREATIVE_MEDIA_R2_ACCESS_KEY_ID: "dummy-r2-access",
      CREATIVE_MEDIA_R2_SECRET_ACCESS_KEY: "dummy-r2-secret",
      CREATIVE_MEDIA_SESSION_SECRET: "x".repeat(32),
    });
    expect(storage).not.toBeNull();
    const url = await storage?.issueRead({
      workspaceId,
      objectKey,
      objectVersion: Buffer.from(
        JSON.stringify({ purpose: "object", workspaceId, key: objectKey }),
      ).toString("base64url"),
      ttlSeconds: 60,
    });
    expect(new URL(url ?? "").hostname).toBe(
      `${accountId}.r2.cloudflarestorage.com`,
    );
  });
});
