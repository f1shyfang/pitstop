import { brandImageInputRequirement } from "../../domain/generation-input-requirements";
import type { ProviderReferenceImage } from "./contracts";

export const PINNED_BRAND_REFERENCE_MODEL_VERSION =
  "64734fe9bb527757ee720f64e35cf8266a8f48449f6ee7722fb2dec26a7a0476";
export const PINNED_BRAND_REFERENCE_MODEL_KEY = "replicate-brand-image";
export const MAX_BRAND_REFERENCE_IMAGE_BYTES =
  brandImageInputRequirement.maxBytes;

export type BrandReferenceMime = "image/jpeg" | "image/png" | "image/webp";

export type BrandReferenceModelConfig = {
  key: string;
  operation: "image" | "video";
  version: string;
  allowBrandReference?: boolean;
};

/** Media is available only to this exact configured key and immutable version. */
export function isPinnedBrandReferenceModel(
  model: BrandReferenceModelConfig,
): boolean {
  return (
    model.allowBrandReference === true &&
    model.key === PINNED_BRAND_REFERENCE_MODEL_KEY &&
    model.operation === "image" &&
    model.version === PINNED_BRAND_REFERENCE_MODEL_VERSION
  );
}

export type ValidatedBrandReference = {
  dataUri: string;
  decodedBytes: Uint8Array;
  mime: BrandReferenceMime;
};

/** Validate materializer output without retaining or logging its image bytes. */
export function validateProviderReferenceImage(
  image: ProviderReferenceImage,
): ValidatedBrandReference | undefined {
  if (
    !image ||
    typeof image !== "object" ||
    typeof image.assetId !== "string" ||
    image.assetId.length < 1 ||
    image.assetId.length > 200 ||
    !isCanonicalAssetVersion(image.version) ||
    !isReferenceMime(image.mime) ||
    typeof image.dataUri !== "string"
  )
    return undefined;

  const match =
    /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(
      image.dataUri,
    );
  const encoded = match?.[2];
  if (!match || match[1] !== image.mime || !encoded) return undefined;
  if (encoded.length > Math.ceil(MAX_BRAND_REFERENCE_IMAGE_BYTES / 3) * 4)
    return undefined;
  if (encoded.length % 4 !== 0) return undefined;

  let decoded: Uint8Array;
  try {
    const buffer = Buffer.from(encoded, "base64");
    if (buffer.toString("base64") !== encoded) return undefined;
    decoded = new Uint8Array(buffer);
  } catch {
    return undefined;
  }
  if (
    decoded.byteLength === 0 ||
    decoded.byteLength > MAX_BRAND_REFERENCE_IMAGE_BYTES
  )
    return undefined;

  return { dataUri: image.dataUri, decodedBytes: decoded, mime: image.mime };
}

function isReferenceMime(value: unknown): value is BrandReferenceMime {
  return (
    value === "image/jpeg" || value === "image/png" || value === "image/webp"
  );
}

function isCanonicalAssetVersion(value: unknown): value is string {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) return false;
  const numeric = Number(value);
  return (
    Number.isSafeInteger(numeric) && numeric > 0 && String(numeric) === value
  );
}
