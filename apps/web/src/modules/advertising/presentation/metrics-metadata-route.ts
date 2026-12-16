import "server-only";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { getDb } from "@/lib/db";
import { publishingKeyringFromEnvironment } from "@/modules/publishing/infrastructure/secrets";
import { createAdvertisingMetricsMetadataRefresher } from "../infrastructure/metrics-metadata";

export const postAdvertisingMetricsMetadata = identityRoute(async (request) => {
  guardMutation(request);
  await readJson(request, z.strictObject({}));
  const actor = await requireActor();
  const match =
    /^\/api\/advertising\/([0-9a-f-]{36})\/accounts\/([0-9a-f-]{36})\/metrics-metadata\/?$/i.exec(
      new URL(request.url).pathname,
    );
  if (!match)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Account identifier is invalid.",
    );
  return createAdvertisingMetricsMetadataRefresher({
    db: getDb(),
    keyring: publishingKeyringFromEnvironment(),
  }).refresh({
    actor,
    workspaceId: match[1],
    accountId: match[2],
    signal: request.signal,
  });
});
