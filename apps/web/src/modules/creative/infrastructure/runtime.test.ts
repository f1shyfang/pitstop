import { afterEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/internal/creative/runner/route";
import { getCreativeRuntime } from "./runtime";

afterEach(() => vi.unstubAllEnvs());

it("returns the existing unavailable response when no database is installed", async () => {
  vi.stubEnv("DATABASE_URL", undefined);
  expect(getCreativeRuntime()).toBeUndefined();
  const response = await POST(
    new Request("http://localhost/api/internal/creative/runner", {
      method: "POST",
    }),
  );
  expect(response.status).toBe(503);
});
