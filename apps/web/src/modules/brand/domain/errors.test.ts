import { describe, expect, it, vi } from "vitest";

describe("Brand error identity across module reloads", () => {
  it("accepts only branded errors with the matching code and status", async () => {
    const previousModule = await import("./errors");
    const validErrors = [
      new previousModule.BrandError("validation", "Invalid input.", 400),
      new previousModule.BrandError("validation", "Body too large.", 413),
      new previousModule.BrandError("conflict", "Revision changed.", 409),
      new previousModule.BrandError("not_found", "Not found.", 404),
      new previousModule.BrandError("forbidden", "Forbidden.", 403),
      new previousModule.BrandError(
        "dependency_unavailable",
        "Unavailable.",
        503,
      ),
    ];
    const mismatchedStatus = new previousModule.BrandError(
      "conflict",
      "Revision changed.",
      400,
    );
    const namedLookalike = Object.assign(new Error("Revision changed."), {
      name: "BrandError",
      code: "conflict",
      status: 409,
    });

    vi.resetModules();
    const currentModule = await import("./errors");

    for (const error of validErrors)
      expect(currentModule.isBrandError(error)).toBe(true);
    expect(currentModule.isBrandError(mismatchedStatus)).toBe(false);
    expect(currentModule.isBrandError(namedLookalike)).toBe(false);
    expect(
      currentModule.isBrandError({
        name: "BrandError",
        code: "conflict",
        status: 409,
        message: "Revision changed.",
      }),
    ).toBe(false);
  });
});
