import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { searchSources } from "./tavily-search";

describe("Tavily HTTP adapter contract", () => {
  let server: ReturnType<typeof createServer> | undefined;
  afterEach(async () => {
    const active = server;
    if (active)
      await new Promise<void>((resolve) => active.close(() => resolve()));
    server = undefined;
  });
  it("uses the fixed provider path, bearer auth and discovery-only output over a local HTTP test service", async () => {
    let requestPath = "";
    let authorization = "";
    let requestBody = "";
    server = createServer((req, res) => {
      requestPath = req.url ?? "";
      authorization = req.headers.authorization ?? "";
      req.on("data", (chunk) => {
        requestBody += chunk.toString();
      });
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            request_id: "fixture-request",
            usage: { credits: 1 },
            results: [
              {
                title: "Example source",
                url: "https://example.org/article?ACCESS_TOKEN=synthetic-secret&utm_source=test",
                content: "Quoted source excerpt",
                score: 0.99,
              },
            ],
          }),
        );
      });
    }).listen(0, "127.0.0.1");
    const listening = server;
    if (!listening) throw new Error("test_server_unavailable");
    await new Promise<void>((resolve) => listening.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("test_server_unavailable");
    const local = `http://127.0.0.1:${address.port}`;
    const result = await searchSources("Acme customer feedback", {
      apiKey: "test-only",
      fetch: async (input, init) => {
        const original = new URL(String(input));
        expect(original.origin).toBe("https://api.tavily.com");
        return fetch(`${local}${original.pathname}`, init);
      },
    });
    expect(requestPath).toBe("/search");
    expect(authorization).toBe("Bearer test-only");
    expect(JSON.parse(requestBody)).toMatchObject({
      search_depth: "basic",
      max_results: 10,
      include_answer: false,
      include_raw_content: false,
      include_usage: true,
    });
    expect(result).toMatchObject({
      provider: "tavily",
      requestId: "fixture-request",
      billingUsageReference: "fixture-request",
      billingUsageUnits: "1",
      outcome: "succeeded",
    });
    expect(result.observations[0]).toMatchObject({
      title: "Example source",
      observedAt: null,
      excerpt: "Quoted source excerpt",
      url: "https://example.org/article?utm_source=test",
    });
    expect(result.observations[0]?.url).not.toContain("synthetic-secret");
  });
  it("leaves metering unknown when Tavily omits usage", async () => {
    const result = await searchSources("Acme customer feedback", {
      apiKey: "test-only",
      fetch: async () =>
        new Response(JSON.stringify({ request_id: "fixture-request", results: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    expect(result.requestId).toBe("fixture-request");
    expect(result.billingUsageReference).toBeUndefined();
    expect(result.billingUsageUnits).toBeUndefined();
  });
  it("rejects invalid usage units rather than presenting them as billable", async () => {
    await expect(
      searchSources("Acme customer feedback", {
        apiKey: "test-only",
        fetch: async () =>
          new Response(JSON.stringify({
            request_id: "fixture-request",
            usage: { credits: 0 },
            results: [],
          }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      }),
    ).rejects.toThrow("tavily_invalid_response");
  });
  it("fails closed without credentials", async () => {
    await expect(searchSources("Acme", {})).rejects.toThrow(
      "tavily_not_configured",
    );
  });
});
