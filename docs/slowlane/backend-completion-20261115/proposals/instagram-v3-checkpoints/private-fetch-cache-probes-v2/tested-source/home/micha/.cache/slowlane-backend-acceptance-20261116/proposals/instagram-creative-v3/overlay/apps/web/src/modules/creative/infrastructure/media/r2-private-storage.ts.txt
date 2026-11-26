import type { MediaReadBudget } from "@/modules/creative/infrastructure/media/read-budget";
import { createS3PrivateMediaStorageFromEnv } from "./s3-private-storage";

/** The compatible transport is shared; this composition only contacts Cloudflare R2. */
export function createR2PrivateMediaStorageFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  operationBudget?: MediaReadBudget,
) {
  if ((env.CREATIVE_MEDIA_STORAGE_PROVIDER ?? "r2") !== "r2")
    throw new Error("Creative media storage must use Cloudflare R2.");
  return createS3PrivateMediaStorageFromEnv(
    {
      ...env,
      CREATIVE_MEDIA_STORAGE_PROVIDER: "r2",
    },
    operationBudget,
  );
}
