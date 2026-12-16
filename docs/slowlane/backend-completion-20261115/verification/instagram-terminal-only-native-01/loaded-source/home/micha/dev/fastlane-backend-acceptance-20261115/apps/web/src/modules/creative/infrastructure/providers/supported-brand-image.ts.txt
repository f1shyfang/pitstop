import {
  PINNED_BRAND_REFERENCE_MODEL_KEY,
  PINNED_BRAND_REFERENCE_MODEL_VERSION,
} from "./brand-image-reference";
import {
  OPENAI_BRAND_IMAGE_MODEL_KEY,
  OPENAI_BRAND_IMAGE_MODEL_VERSION,
} from "./openai-brand-image-reference";

/** Exact historical contracts remain readable; runtime admission selects OpenAI only. */
export function isSupportedBrandImageContract(model: string, version: string) {
  return (
    (model === OPENAI_BRAND_IMAGE_MODEL_KEY &&
      version === OPENAI_BRAND_IMAGE_MODEL_VERSION) ||
    (model === PINNED_BRAND_REFERENCE_MODEL_KEY &&
      version === PINNED_BRAND_REFERENCE_MODEL_VERSION)
  );
}
