/** Controlled provider HTTP, genuine mounted OAuth/owner/Billing/vault producers. */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { GET as callback } from "@/app/api/publishing/connections/instagram/callback/route";
import { GET as candidates } from "@/app/api/publishing/oauth/[workspaceId]/[flowId]/route";
import { POST as select } from "@/app/api/publishing/oauth/[workspaceId]/[flowId]/select/route";
import {
  GET as opening,
  POST as recover,
} from "@/app/api/publishing/workspaces/[workspaceId]/connection-capacity/route";
import { POST as start } from "@/app/api/publishing/workspaces/[workspaceId]/connections/[provider]/route";
export const actualInstagramFixtureScopes = [
  "instagram_basic",
  "instagram_content_publish",
  "pages_show_list",
  "pages_read_engagement",
  "ads_read",
];
export const fixtureInstagramSubject = "17840000000000001";
export function controlledInstagramGraph(
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
): Response | null {
  const url = new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
  );
  if (url.origin !== "https://graph.facebook.com") return null;
  if (url.pathname === "/v27.0/oauth/access_token")
    return Response.json({
      access_token: "controlled-original-user",
      expires_in: 3600,
    });
  if (
    new Headers(init?.headers).get("authorization") !==
    "Bearer controlled-original-user"
  )
    throw new Error("controlled_original_user_bearer_required");
  switch (url.pathname) {
    case "/v27.0/me":
      return Response.json({ id: "987654321" });
    case "/v27.0/me/permissions":
      return Response.json({
        data: actualInstagramFixtureScopes.map((permission) => ({
          permission,
          status: "granted",
        })),
      });
    case "/v27.0/me/accounts":
      return Response.json({
        data: [
          {
            id: "123456789",
            name: "Controlled actual Page",
            access_token: "controlled-original-page",
            tasks: ["ANALYZE", "CREATE_CONTENT"],
            instagram_business_account: {
              id: fixtureInstagramSubject,
              username: "controlled_original",
            },
          },
        ],
      });
    case `/v27.0/${fixtureInstagramSubject}/content_publishing_limit`:
      return Response.json({
        data: [
          {
            quota_usage: 0,
            config: { quota_total: 100, quota_duration: 86400 },
          },
        ],
      });
    case "/v27.0/ig_hashtag_search":
      return Response.json({ data: [{ id: "17890000000000001" }] });
    case "/v27.0/17890000000000001/top_media":
      return Response.json({ data: [] });
    default:
      throw new Error("undeclared_controlled_graph_path");
  }
}
export async function connectOwnedInstagram(workspaceId: string) {
  const origin = process.env.APP_ORIGIN;
  if (!origin) throw new Error("owned_origin_required");
  const request = (path: string, body?: unknown) =>
    new Request(origin + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const data = async (response: Response) => {
    const value: unknown = await response.json();
    if (!response.ok)
      throw new Error(
        `actual_oauth_${response.status}:${JSON.stringify(value)}`,
      );
    return z.object({ data: z.unknown() }).parse(value).data;
  };
  const state = z
    .object({ state: z.string(), snapshotSequence: z.string() })
    .parse(
      await data(
        await opening(
          request(
            `/api/publishing/workspaces/${workspaceId}/connection-capacity`,
          ),
        ),
      ),
    );
  if (state.state === "unavailable")
    await data(
      await recover(
        request(
          `/api/publishing/workspaces/${workspaceId}/connection-capacity`,
          {
            operationId: randomUUID(),
            expectedSnapshotSequence: state.snapshotSequence,
            disclosureVersion: "current-publishing-connections-v1",
          },
        ),
      ),
    );
  const begun = z
    .object({ authorizationUrl: z.string().url(), flowId: z.uuid() })
    .parse(
      await data(
        await start(
          request(
            `/api/publishing/workspaces/${workspaceId}/connections/instagram`,
            { mode: "connect", requestKey: randomUUID() },
          ),
        ),
      ),
    );
  const auth = new URL(begun.authorizationUrl),
    result = await callback(
      request(
        `/api/publishing/connections/instagram/callback?state=${encodeURIComponent(auth.searchParams.get("state") ?? "")}&code=controlled-original-code`,
      ),
    );
  if (result.status !== 303)
    throw new Error(`actual_oauth_callback_${result.status}`);
  const offered = z
    .object({ revision: z.string() })
    .parse(
      await data(
        await candidates(
          request(`/api/publishing/oauth/${workspaceId}/${begun.flowId}`),
        ),
      ),
    );
  return z.object({ accountId: z.uuid() }).parse(
    await data(
      await select(
        request(`/api/publishing/oauth/${workspaceId}/${begun.flowId}/select`, {
          providerSubject: fixtureInstagramSubject,
          expectedFlowRevision: offered.revision,
        }),
      ),
    ),
  );
}
