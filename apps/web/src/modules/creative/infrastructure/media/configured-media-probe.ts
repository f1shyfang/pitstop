import { createDecodedMediaProbe } from "./decoded-media-probe";
import { createSandboxDecodedMediaProbe } from "./sandbox-decoded-media-probe";

export function createConfiguredMediaProbe() {
  const provider = process.env.CREATIVE_MEDIA_DECODER_PROVIDER ?? "bwrap";
  if (provider === "bwrap") return createDecodedMediaProbe();
  if (provider === "sandbox")
    return createSandboxDecodedMediaProbe({
      snapshotId: process.env.CREATIVE_MEDIA_DECODER_SNAPSHOT_ID ?? "",
    });
  throw new Error("Unsupported private media decoder provider.");
}
