import { describe, expect, it } from "vitest";
import {
  isPinnedBrandReferenceModel,
  MAX_BRAND_REFERENCE_IMAGE_BYTES,
  PINNED_BRAND_REFERENCE_MODEL_KEY,
  PINNED_BRAND_REFERENCE_MODEL_VERSION,
  validateProviderReferenceImage,
} from "./brand-image-reference";
import type { ProviderReferenceImage } from "./contracts";

const image: ProviderReferenceImage = {
  assetId: "asset-123",
  version: "2",
  mime: "image/png",
  dataUri: `data:image/png;base64,${Buffer.from("verified image bytes").toString("base64")}`,
};

describe("Brand reference provider contract", () => {
  it("accepts only the explicitly named immutable image model", () => {
    expect(
      isPinnedBrandReferenceModel({
        key: PINNED_BRAND_REFERENCE_MODEL_KEY,
        operation: "image",
        version: PINNED_BRAND_REFERENCE_MODEL_VERSION,
        allowBrandReference: true,
      }),
    ).toBe(true);
    expect(
      isPinnedBrandReferenceModel({
        key: PINNED_BRAND_REFERENCE_MODEL_KEY,
        operation: "image",
        version: "a".repeat(64),
        allowBrandReference: true,
      }),
    ).toBe(false);
    expect(
      isPinnedBrandReferenceModel({
        key: "other-image-model",
        operation: "image",
        version: PINNED_BRAND_REFERENCE_MODEL_VERSION,
        allowBrandReference: true,
      }),
    ).toBe(false);
  });

  it("accepts bounded canonical JPEG, PNG, and WebP data URIs only", () => {
    for (const mime of ["image/jpeg", "image/png", "image/webp"] as const) {
      expect(
        validateProviderReferenceImage({
          ...image,
          mime,
          dataUri: `data:${mime};base64,${Buffer.from("bytes").toString("base64")}`,
        }),
      ).toBeDefined();
    }
    expect(
      validateProviderReferenceImage({
        ...image,
        mime: "image/gif" as ProviderReferenceImage["mime"],
      }),
    ).toBeUndefined();
    expect(
      validateProviderReferenceImage({
        ...image,
        dataUri: "data:image/png;base64,not-valid!",
      }),
    ).toBeUndefined();
    expect(
      validateProviderReferenceImage({
        ...image,
        dataUri: `data:image/png;base64,${Buffer.alloc(MAX_BRAND_REFERENCE_IMAGE_BYTES + 1).toString("base64")}`,
      }),
    ).toBeUndefined();
    for (const version of ["0", "01", "9007199254740992", "1.5"]) {
      expect(
        validateProviderReferenceImage({ ...image, version }),
      ).toBeUndefined();
    }
  });
});
