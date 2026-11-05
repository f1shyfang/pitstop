import assert from "node:assert/strict";
import test from "node:test";
import { inspectCreativeProviderReadiness } from "./creative-provider-readiness.mjs";

const complete = {
  OPENAI_API_KEY: "test-openai-key",
  CREATIVE_OPENAI_MANUAL_UNCERTAINTY_RECONCILIATION: "enabled",
  CREATIVE_MEDIA_STORAGE_PROVIDER: "r2",
  CREATIVE_MEDIA_R2_ACCOUNT_ID: "a".repeat(32),
  CREATIVE_MEDIA_R2_BUCKET: "isolated-test-bucket",
  CREATIVE_MEDIA_R2_ACCESS_KEY_ID: "test-access-key",
  CREATIVE_MEDIA_R2_SECRET_ACCESS_KEY: "test-storage-secret",
  CREATIVE_MEDIA_SESSION_SECRET: "x".repeat(32),
  CREATIVE_MEDIA_DECODER_PROVIDER: "bwrap",
  CREATIVE_BWRAP_PATH: "/tools/bwrap",
  CREATIVE_PRLIMIT_PATH: "/tools/prlimit",
  CREATIVE_IDENTIFY_PATH: "/tools/identify",
  CREATIVE_CONVERT_PATH: "/tools/convert",
  CREATIVE_FFPROBE_PATH: "/tools/ffprobe",
  CREATIVE_FFMPEG_PATH: "/tools/ffmpeg",
};

test("readiness requires OpenAI, Cloudflare R2 and all decoder tools", () => {
  const result = inspectCreativeProviderReadiness(complete, {
    isExecutable: () => true,
  });
  assert.equal(result.configured, true);
  assert.deepEqual(
    result.groups.map((group) => group.ready),
    [true, true, true],
  );
});

test("AWS cannot satisfy project storage readiness", () => {
  const result = inspectCreativeProviderReadiness(
    {
      ...complete,
      CREATIVE_MEDIA_STORAGE_PROVIDER: "s3",
    },
    { isExecutable: () => true },
  );
  assert.equal(result.configured, false);
  assert.equal(result.groups[1].checks[0].status, "missing");
});

test("report only exposes presence and never configured secret values", () => {
  const result = inspectCreativeProviderReadiness(complete, {
    isExecutable: () => true,
  });
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(complete.OPENAI_API_KEY), false);
  assert.equal(
    serialized.includes(complete.CREATIVE_MEDIA_R2_SECRET_ACCESS_KEY),
    false,
  );
  assert.equal(
    serialized.includes(complete.CREATIVE_MEDIA_SESSION_SECRET),
    false,
  );
  assert.equal(
    serialized.includes(
      "CREATIVE_OPENAI_MANUAL_UNCERTAINTY_RECONCILIATION=enabled",
    ),
    true,
  );
});

test("missing provider token or opt-in is reported without values", () => {
  const result = inspectCreativeProviderReadiness(
    {
      ...complete,
      OPENAI_API_KEY: "",
      CREATIVE_OPENAI_MANUAL_UNCERTAINTY_RECONCILIATION: "off",
    },
    { isExecutable: () => true },
  );
  assert.equal(result.groups[0].checks[0].status, "missing");
  assert.equal(result.groups[0].checks[1].status, "missing");
  assert.equal(result.configured, false);
});

test("sandbox decoder needs both a valid snapshot ID and runtime authorization", () => {
  const base = {
    CREATIVE_MEDIA_DECODER_PROVIDER: "sandbox",
    CREATIVE_MEDIA_DECODER_SNAPSHOT_ID: "snapshot_123456",
  };
  const authorized = inspectCreativeProviderReadiness(
    { ...complete, ...base, VERCEL: "1" },
    { isExecutable: () => false },
  );
  assert.deepEqual(
    authorized.groups[2].checks.map((check) => check.status),
    ["present", "present"],
  );

  const missingAuthorization = inspectCreativeProviderReadiness(
    { ...complete, ...base },
    { isExecutable: () => false },
  );
  assert.deepEqual(
    missingAuthorization.groups[2].checks.map((check) => check.status),
    ["present", "missing"],
  );

  const invalidSnapshot = inspectCreativeProviderReadiness(
    {
      ...complete,
      ...base,
      CREATIVE_MEDIA_DECODER_SNAPSHOT_ID: "https://example.invalid",
      VERCEL: "1",
    },
    { isExecutable: () => false },
  );
  assert.deepEqual(
    invalidSnapshot.groups[2].checks.map((check) => check.status),
    ["missing", "present"],
  );
});
