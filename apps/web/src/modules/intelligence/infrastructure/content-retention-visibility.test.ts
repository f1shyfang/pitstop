import { expect, it } from "vitest";
import {
  visibleEvidence,
  visibleInsight,
} from "./content-retention-visibility";

it("keeps expired management projections free of arbitrary private columns", () => {
  const privateText = "Private observation and receipt bytes";
  const row = {
    id: "safe-id",
    kind: "manual_customer",
    origin: "manual",
    sourceClass: "manual_review",
    version: 3,
    current_revision: 2,
    created_at: "2025-01-01",
    captured_at: "2025-01-01",
    expired: true,
    excerpt: privateText,
    reference_url: privateText,
    external_id: privateText,
    provider_metadata: { privateText },
    future_private_column: privateText,
    title: privateText,
    body: privateText,
    windowStart: privateText,
    windowEnd: privateText,
    limitations: privateText,
    method: privateText,
    sampleCount: 51,
    sources: [{ privateText }],
  };
  for (const projection of [visibleEvidence(row), visibleInsight(row)]) {
    expect(projection).toMatchObject({
      id: "safe-id",
      version: 3,
      expired: true,
    });
    expect(JSON.stringify(projection)).not.toContain(privateText);
    expect(projection).not.toHaveProperty("future_private_column");
    expect(projection).not.toHaveProperty("provider_metadata");
  }
});
it("preserves the established healthy projection without adding an expiry field", () => {
  const row = {
    id: "safe-id",
    excerpt: "Retained current observation",
    status: "draft",
    version: 1,
  };
  expect(visibleEvidence({ ...row, expired: false })).toEqual(row);
  expect(visibleInsight({ ...row, expired: false })).toEqual(row);
});
