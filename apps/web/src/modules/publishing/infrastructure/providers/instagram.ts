import "server-only";
import { z } from "zod";
import {
  assertSuccess,
  type ProviderTransport,
  responseJson,
} from "../transport";
import type { ProviderEvidence } from "./contracts";
import { legacyInstagramPublicEvidence } from "./instagram-public-evidence";

function graphBase(version: string): string {
  if (!/^v\d+\.\d+$/.test(version))
    throw new Error("Meta Graph API version is not configured correctly.");
  return `https://graph.facebook.com/${version}`;
}

export async function instagramCreateReel(
  transport: ProviderTransport,
  input: {
    version: string;
    token: string;
    instagramUserId: string;
    hostedVideoUrl: string;
    caption: string;
    requiredDisclosures?: readonly string[];
  },
) {
  if (input.requiredDisclosures?.length)
    throw new Error("Instagram cannot represent an approved disclosure.");
  const url = new URL(
    `${graphBase(input.version)}/${encodeURIComponent(input.instagramUserId)}/media`,
  );
  url.searchParams.set("media_type", "REELS");
  url.searchParams.set("video_url", input.hostedVideoUrl);
  url.searchParams.set("caption", input.caption);
  url.searchParams.set("share_to_feed", "true");
  const response = await transport.request("instagram", {
    url: url.toString(),
    method: "POST",
    token: input.token,
  });
  await assertSuccess(response);
  const parsed = z
    .object({ id: z.string().min(1) })
    .safeParse(await responseJson(response));
  if (!parsed.success)
    throw new Error("Instagram did not return a Reel container identifier.");
  return parsed.data.id;
}

export async function instagramContainerStatus(
  transport: ProviderTransport,
  input: {
    version: string;
    token: string;
    containerId: string;
  },
) {
  const url = new URL(
    `${graphBase(input.version)}/${encodeURIComponent(input.containerId)}`,
  );
  url.searchParams.set("fields", "status_code");
  const response = await transport.request("instagram", {
    url: url.toString(),
    token: input.token,
  });
  await assertSuccess(response);
  const parsed = z
    .object({
      status_code: z.enum(["IN_PROGRESS", "FINISHED", "ERROR", "EXPIRED"]),
    })
    .safeParse(await responseJson(response));
  if (!parsed.success)
    throw new Error("Instagram returned an unrecognized container status.");
  return parsed.data.status_code;
}

export async function instagramPublishReel(
  transport: ProviderTransport,
  input: {
    version: string;
    token: string;
    instagramUserId: string;
    containerId: string;
    containerStatus: string;
  },
) {
  if (input.containerStatus !== "FINISHED")
    throw new Error("Instagram Reel container is not ready to publish.");
  const url = new URL(
    `${graphBase(input.version)}/${encodeURIComponent(input.instagramUserId)}/media_publish`,
  );
  url.searchParams.set("creation_id", input.containerId);
  const response = await transport.request("instagram", {
    url: url.toString(),
    method: "POST",
    token: input.token,
  });
  await assertSuccess(response);
  const parsed = z
    .object({ id: z.string().min(1) })
    .safeParse(await responseJson(response));
  if (!parsed.success)
    throw new Error("Instagram publish response omitted the media identifier.");
  return parsed.data.id;
}

export async function instagramPublicEvidence(
  transport: ProviderTransport,
  input: { version: string; token: string; mediaId: string },
): Promise<ProviderEvidence> {
  return legacyInstagramPublicEvidence(transport, input);
}
