import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  actor: vi.fn(),
  transaction: vi.fn(),
  database: vi.fn(() => {
    throw new Error("database_must_not_be_resolved");
  }),
  binding: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ getDb: calls.database }));
vi.mock("@/lib/auth/actor", () => ({ requireActor: calls.actor }));
vi.mock("@/lib/auth/workspace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/workspace")>()),
  withWorkspaceMutation: calls.transaction,
}));
vi.mock("../infrastructure/pilot-capacity-composition", () => ({
  getAdvertisingPilotCapacityBinding: calls.binding,
}));

import { DELETE } from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/route";
import { POST } from "@/app/api/advertising/[workspaceId]/campaigns/route";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const campaignId = "10000000-0000-4000-8000-000000000001";
function request(
  body: unknown,
  key: string | null = "20000000-0000-4000-8000-000000000001",
  method = "POST",
) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    origin: "https://slowlane.example",
    "sec-fetch-site": "same-origin",
  };
  if (key !== null) headers["Idempotency-Key"] = key;
  return new Request(
    `https://slowlane.example/api/advertising/${workspaceId}/campaigns${method === "DELETE" ? `/${campaignId}` : ""}`,
    { method, headers, body: JSON.stringify(body) },
  );
}
const previousOrigin = process.env.APP_ORIGIN;
beforeEach(() => {
  process.env.APP_ORIGIN = "https://slowlane.example";
});
afterEach(() => {
  vi.clearAllMocks();
  if (previousOrigin === undefined) delete process.env.APP_ORIGIN;
  else process.env.APP_ORIGIN = previousOrigin;
});

describe("actual mounted capacity HTTP command boundary (negative-only)", () => {
  it.each([null, "has spaces in key", "short", "x".repeat(129)])(
    "requires a retainable original request key before auth/producer",
    async (key) => {
      const response = await POST(request({ name: "My draft" }, key));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: { code: "VALIDATION_ERROR" },
      });
      expect(calls.actor).not.toHaveBeenCalled();
      expect(calls.transaction).not.toHaveBeenCalled();
      expect(calls.binding).not.toHaveBeenCalled();
      expect(calls.database).not.toHaveBeenCalled();
    },
  );
  it.each([
    { grantId: campaignId },
    { allocationId: campaignId },
    { approved: true },
    { material: { name: "other" } },
  ])(
    "rejects caller authority/material on ordinary creation",
    async (fields) => {
      const response = await POST(request({ name: "My draft", ...fields }));
      expect(response.status).toBe(400);
      expect(calls.actor).not.toHaveBeenCalled();
      expect(calls.binding).not.toHaveBeenCalled();
      expect(calls.database).not.toHaveBeenCalled();
    },
  );
  it.each([
    { expectedRevision: 2 },
    { expectedRevision: 2, expectedIntentGeneration: 1, remotePaused: true },
    {
      expectedRevision: 2,
      expectedIntentGeneration: 1,
      terminalReceiptId: campaignId,
    },
    { expectedRevision: 2, expectedIntentGeneration: 1, restore: true },
  ])(
    "accepts neither an omitted intent fence nor an asserted archive proof",
    async (body) => {
      const response = await DELETE(request(body, undefined, "DELETE"));
      expect(response.status).toBe(400);
      expect(calls.actor).not.toHaveBeenCalled();
      expect(calls.binding).not.toHaveBeenCalled();
      expect(calls.database).not.toHaveBeenCalled();
    },
  );
});
