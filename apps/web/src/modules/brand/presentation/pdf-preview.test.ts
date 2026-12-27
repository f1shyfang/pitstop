import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/brand/[workspaceId]/pdf-preview/route";
import { notFound } from "@/lib/api/errors";
import { pdfLimit } from "../domain/pdf-kit";
import { fixturePdf } from "../evaluation/pdf-fixture";

const { read, extract } = vi.hoisted(() => ({
  read: vi.fn(),
  extract: vi.fn(),
}));
vi.mock("../infrastructure/pdf-extractor", () => ({ extractPdf: extract }));
vi.mock("./runtime", () => ({
  getBrandComposition: () => ({
    identity: { withAuthorizedRead: read },
    service: { getProfile: async () => ({ revision: 4 }) },
  }),
}));

const workspaceId = "6a6a1b51-1111-4111-8111-80eec82dd001";
const origin = "http://127.0.0.1:3000";
const url = `${origin}/api/brand/${workspaceId}/pdf-preview`;
const context = { params: Promise.resolve({ workspaceId }) };
function post(
  headers: Record<string, string> = {},
  body: BodyInit = fixturePdf(),
) {
  return POST(
    new Request(url, {
      method: "POST",
      body,
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/pdf",
        "X-Brand-Pdf-Rights": "confirmed",
        "X-Brand-Revision": "4",
        ...headers,
      },
    }),
    context,
  );
}
beforeEach(() => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("APP_ORIGIN", origin);
  vi.stubEnv("DATABASE_URL", "postgres://127.0.0.1/brand");
  vi.stubEnv("BRAND_PDF_WORKSPACE_ID", workspaceId);
  read.mockImplementation(async (_req, _id, _role, run) =>
    run({}, { workspaceId, actor: { userId: "actor" } }),
  );
  extract.mockResolvedValue([{ field: "name", options: ["Private"] }]);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("authorizes twice and returns only a private review for the requested workspace", async () => {
  expect(await (await GET(new Request(url), context)).json()).toMatchObject({
    data: { available: true },
  });
  read.mockClear();
  const response = await post();
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.json()).toMatchObject({
    data: {
      workspaceId,
      revision: 4,
      candidates: [{ field: "name", options: ["Private"] }],
    },
  });
  expect(read).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenCalledWith(
    expect.any(Request),
    workspaceId,
    "member",
    expect.any(Function),
  );
  expect(extract).toHaveBeenCalledOnce();
});
it.each([
  ["NODE_ENV", "production"],
  ["BRAND_PDF_WORKSPACE_ID", "other"],
  ["APP_ORIGIN", "https://app.example"],
  ["DATABASE_URL", "postgres://db.example/brand"],
])("stays unavailable if %s is outside the pilot", async (key, value) => {
  vi.stubEnv(key, value);
  expect(await (await GET(new Request(url), context)).json()).toMatchObject({
    data: { available: false },
  });
  expect((await post()).status).toBe(404);
  expect(read).not.toHaveBeenCalled();
  expect(extract).not.toHaveBeenCalled();
});
it("checks consent, origin, type, actual bytes, membership and revision before parsing", async () => {
  expect((await post({ "X-Brand-Pdf-Rights": "" })).status).toBe(403);
  expect((await post({ origin: "https://wrong.test" })).status).toBe(403);
  expect((await post({ "content-type": "text/plain" })).status).toBe(415);
  expect(
    (await post({ "content-length": "2" }, new Uint8Array(pdfLimit + 1)))
      .status,
  ).toBe(413);
  expect((await post({ "X-Brand-Revision": "3" })).status).toBe(409);
  read.mockRejectedValueOnce(notFound());
  expect((await post()).status).toBe(404);
  expect(extract).not.toHaveBeenCalled();
});
it("discards private previews if access or knowledge changes during extraction", async () => {
  for (const [status, after] of [
    [
      404,
      () => {
        throw notFound();
      },
    ],
    [404, () => ({ actor: "other", revision: 4 })],
    [409, () => ({ actor: "actor", revision: 5 })],
  ] as const) {
    read
      .mockResolvedValueOnce({ actor: "actor", revision: 4 })
      .mockImplementationOnce(after);
    const result = await post();
    expect(result.status).toBe(status);
    expect(await result.text()).not.toContain("Private");
  }
});

it.each(["127.0.0.1", "[::1]"])(
  "checks the exact Host when Next normalizes %s to localhost",
  async (address) => {
    const app = `http://${address}:3000`;
    vi.stubEnv("APP_ORIGIN", app);
    const preview = (host: string) =>
      GET(new NextRequest(app, { headers: { host } }), context);
    expect(await (await preview(`${address}:3000`)).json()).toMatchObject({
      data: { available: true },
    });
    for (const host of [
      "localhost:3000",
      "other.test:3000",
      `${address}:3001`,
    ]) {
      expect(await (await preview(host)).json()).toMatchObject({
        data: { available: false },
      });
    }
    expect(read).toHaveBeenCalledOnce();
  },
);
