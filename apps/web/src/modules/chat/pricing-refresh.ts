import { timingSafeEqual } from "node:crypto";

export function createPricingRefreshHandler(deps: {
  secret: () => string | undefined;
  refresh: () => Promise<{ status: string; [key: string]: unknown }>;
}) {
  return async (request: Request) => {
    const secret = deps.secret();
    const expected = Buffer.from(`Bearer ${secret ?? ""}`);
    const actual = Buffer.from(request.headers.get("authorization") ?? "");
    const headers = { "Cache-Control": "private, no-store" };
    if (
      !secret ||
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    )
      return Response.json({ error: "Unauthorized" }, { status: 401, headers });
    try {
      const pricing = await deps.refresh();
      return Response.json(
        { pricing },
        { status: pricing.status === "verified" ? 200 : 503, headers },
      );
    } catch {
      return Response.json(
        {
          error:
            "Pricing validation is unavailable; no budget or model settings were changed.",
        },
        { status: 503, headers },
      );
    }
  };
}
