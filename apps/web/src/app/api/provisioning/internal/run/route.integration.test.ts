import { beforeEach, describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import { POST } from "./route";

const { getDb, requireServiceCapability } = vi.hoisted(() => ({
  getDb: vi.fn(),
  requireServiceCapability: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ getDb: (...args: unknown[]) => getDb(...args) }));
vi.mock("@/lib/jobs/service", () => ({
  requireServiceCapability: (...args: unknown[]) =>
    requireServiceCapability(...args),
  withServiceWorkspaceMutation: vi.fn(),
}));

describe("bound provisioning job runner route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireServiceCapability.mockImplementation(() => {
      throw new IdentityError("FORBIDDEN", "Service capability is required.");
    });
  });

  it("checks the shared runner capability before opening the database", async () => {
    const response = await POST(
      new Request("https://app.example/api/provisioning/internal/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ maxJobs: 1 }),
      }),
    );
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.error.code).toBe("FORBIDDEN");
    expect(requireServiceCapability).toHaveBeenCalledOnce();
    expect(requireServiceCapability).toHaveBeenCalledWith(
      expect.any(Request),
      "provisioning.jobs.run",
    );
    expect(getDb).not.toHaveBeenCalled();
  });
});
