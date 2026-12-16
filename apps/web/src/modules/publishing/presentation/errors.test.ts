import { describe, expect, it } from "vitest";
import { identityRoute } from "@/lib/api/route";
import { CreativeAssetUnavailableError } from "@/modules/creative/infrastructure/creative-asset";
import { DistributionMediaUnavailableError } from "@/modules/creative/infrastructure/distribution-media";
import { withPublishingErrors } from "./errors";

const request = () =>
  new Request(
    "https://owned.example/api/publishing/workspaces/00000000-0000-4000-8000-000000000001/drafts",
  );
describe("Publishing owning media error boundary", () => {
  it("returns a closed media conflict when the Creative asset owner rejects a stale or unavailable asset", async () => {
    const response = await identityRoute(
      withPublishingErrors(async () => {
        throw new CreativeAssetUnavailableError();
      }),
    )(request());
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: {
        code: "CONFLICT",
        message: "One or more media assets are unavailable for this operation.",
      },
    });
  });
  it("preserves the existing immutable distribution-media conflict", async () => {
    const response = await identityRoute(
      withPublishingErrors(async () => {
        throw new DistributionMediaUnavailableError();
      }),
    )(request());
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { code: "CONFLICT" },
    });
  });
  it("does not translate unrelated faults or error-shaped objects into a recoverable media conflict", async () => {
    const response = await identityRoute(
      withPublishingErrors(async () => {
        throw {
          code: "MEDIA_NOT_AVAILABLE",
          message: "Untrusted failure sentinel",
        };
      }),
    )(request());
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain(
      "Untrusted failure sentinel",
    );
  });
});
