import { identityRoute } from "@/lib/api/route";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";
import { oauthCallbackHandler } from "@/modules/publishing/presentation/handlers";

const callbackJson = identityRoute(
  withPublishingErrors((request) => oauthCallbackHandler(request, "instagram")),
);

export async function GET(request: Request): Promise<Response> {
  const result = await callbackJson(request);
  if (!result.ok) return result;
  let envelope: { data?: { status?: string; flowId?: string } };
  try {
    envelope = await result.clone().json();
  } catch {
    return result;
  }
  const configuredOrigin = process.env.APP_ORIGIN;
  if (!configuredOrigin) return result;
  let redirect: URL;
  try {
    redirect = new URL("/settings/integrations", configuredOrigin);
  } catch {
    return result;
  }
  if (envelope.data?.status === "selecting" && envelope.data.flowId)
    redirect.searchParams.set("publishingFlow", envelope.data.flowId);
  else if (envelope.data?.status === "no_accounts")
    redirect.searchParams.set("publishingConnection", "no_accounts");
  else if (envelope.data?.status === "denied")
    redirect.searchParams.set("publishingConnection", "denied");
  return Response.redirect(redirect, 303);
}
