import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/workspaces/[workspaceId]/creative/brand-reference/route";

const h = vi.hoisted(() => ({
  runtime: undefined as
    | {
        generation: {
          GETBrandReference: (request: Request) => Promise<Response>;
        };
      }
    | undefined,
}));
vi.mock("@/modules/creative/infrastructure/runtime", () => ({
  getCreativeRuntime: () => h.runtime,
  creativeUnavailableResponse: () =>
    Response.json({ error: { code: "PROVIDER_UNAVAILABLE" } }, { status: 503 }),
}));
afterEach(() => {
  h.runtime = undefined;
});
describe("mounted Brand reference review route", () => {
  it("passes the original authenticated request to the existing generation handler", async () => {
    const response = Response.json({ data: { eligible: false } });
    const handler = vi.fn(async () => response);
    h.runtime = { generation: { GETBrandReference: handler } };
    const request = new Request(
      "https://app.test/api/workspaces/actual-workspace/creative/brand-reference?model=actual-configured-id",
      { headers: { authorization: "controlled-session" } },
    );
    expect(await GET(request)).toBe(response);
    expect(handler).toHaveBeenCalledWith(request);
  });
  it("keeps the existing unavailable composition gate", async () => {
    const response = await GET(
      new Request(
        "https://app.test/api/workspaces/current/creative/brand-reference?model=one",
      ),
    );
    expect(response.status).toBe(503);
  });
});
