import { expect, it } from "vitest";
import { assertInstagramResponseAvailable } from "./instagram-response";

it("accepts absent usage headers and actual positive nonexhausted counters", () => {
  expect(() =>
    assertInstagramResponseAvailable(Response.json({})),
  ).not.toThrow();
  expect(() =>
    assertInstagramResponseAvailable(
      Response.json(
        {},
        {
          headers: {
            "x-app-usage": JSON.stringify({
              call_count: 2,
              total_cputime: 3,
              total_time: 4,
            }),
          },
        },
      ),
    ),
  ).not.toThrow();
});
it.each<Record<string, string>>([
  { "x-app-usage": "{}" },
  { "x-app-usage": JSON.stringify({ call_count: 100 }) },
  { "x-app-usage": "invalid" },
  {
    "x-business-use-case-usage": JSON.stringify({
      privateBusiness: [{ call_count: 100, total_time: 0, total_cputime: 0 }],
    }),
  },
])("refuses unavailable or exhausted provider rate facts %#", (headers) => {
  let cancelled = 0;
  const response = new Response(
    new ReadableStream({
      cancel() {
        cancelled++;
      },
    }),
    { headers },
  );
  expect(() => assertInstagramResponseAvailable(response)).toThrow(
    "instagram_provider_response_unavailable",
  );
  expect(cancelled).toBe(1);
});
it("refuses 429 before a response body is consumed", () => {
  expect(() =>
    assertInstagramResponseAvailable(
      Response.json({ error: { message: "private" } }, { status: 429 }),
    ),
  ).toThrow("instagram_provider_response_unavailable");
});
