import { expect, it, vi } from "vitest";
import { createPricingRefreshHandler } from "./pricing-refresh";

it("authenticates the exact cron bearer before any refresh", async () => {
  const refresh = vi.fn(async () => ({ status: "verified" }));
  const handler = createPricingRefreshHandler({
    secret: () => "test-secret",
    refresh,
  });
  for (const token of ["", "Bearer wrong", "Bearer test-secreu"]) {
    expect(
      (
        await handler(
          new Request("https://example.test/api/internal/relay/pricing", {
            headers: { authorization: token },
          }),
        )
      ).status,
    ).toBe(401);
  }
  expect(refresh).not.toHaveBeenCalled();
  const response = await handler(
    new Request("https://example.test/api/internal/relay/pricing", {
      headers: { authorization: "Bearer test-secret" },
    }),
  );
  expect(response.status).toBe(200);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});
it("refuses a missing secret and reports unverified prices without exposing errors", async () => {
  const refresh = vi.fn(async () => ({ status: "unverified" }));
  expect(
    (
      await createPricingRefreshHandler({ secret: () => undefined, refresh })(
        new Request("https://example.test"),
      )
    ).status,
  ).toBe(401);
  expect(refresh).not.toHaveBeenCalled();
  expect(
    (
      await createPricingRefreshHandler({ secret: () => "key", refresh })(
        new Request("https://example.test", {
          headers: { authorization: "Bearer key" },
        }),
      )
    ).status,
  ).toBe(503);
});
