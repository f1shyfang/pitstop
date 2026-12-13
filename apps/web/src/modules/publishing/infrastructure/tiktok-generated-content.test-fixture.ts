/** Controlled HTTP over actual producers. No generation/publication success row is seeded. */
import { randomUUID } from "node:crypto";
import { expect, vi } from "vitest";
import {
  type DeletionWorkspace,
  deletionOrigin,
} from "@/modules/creative/infrastructure/generated-output-deletion.native-fixture";
import {
  type configureLinkedWorkflow,
  linkedData,
  linkedRequest,
} from "./linked-draft-workflow.test-fixture";

export function configureGeneratedTikTokTransport(
  base: ReturnType<typeof configureLinkedWorkflow>,
) {
  for (const [name, value] of Object.entries({
    TIKTOK_CLIENT_KEY: "controlled-generated-client",
    TIKTOK_CLIENT_SECRET: "controlled-generated-secret",
    PUBLISHING_TIKTOK_DIRECT_AUDIT_SHA256: "a".repeat(64),
    PUBLISHING_TIKTOK_SCHEDULING_REVIEW_SHA256: "b".repeat(64),
    PUBLISHING_TIKTOK_URL_PROPERTY_SHA256: "c".repeat(64),
  }))
    vi.stubEnv(name, value);
  const subject = `generated-tiktok-${randomUUID()}`;
  const publishId = "v_direct~generated-caption";
  const publicId = "9007199254740993";
  const calls: string[] = [],
    initializeBodies: {
      post_info: Record<string, unknown>;
      source_info: { source: string; video_url: string };
    }[] = [],
    pulls: Uint8Array[] = [];
  let statusReads = 0,
    creatorReads = 0;
  let expectedBytes: Uint8Array | undefined;
  const fetcher: typeof fetch = async (input, init) => {
    const u = new URL(input instanceof Request ? input.url : String(input));
    if (u.origin !== "https://open.tiktokapis.com")
      return base.fetch(input, init);
    if (
      (init?.method ?? "GET") !==
      (u.pathname === "/v2/user/info/" ? "GET" : "POST")
    )
      throw Error("unowned_tiktok_method");
    calls.push(`${init?.method ?? "GET"} ${u.pathname}`);
    if (u.pathname === "/v2/oauth/token/")
      return Response.json({
        access_token: "controlled-generated-tiktok-token",
        expires_in: 3600,
        scope: "user.info.basic,video.publish,video.upload",
      });
    if (u.pathname === "/v2/user/info/") {
      if (u.searchParams.get("fields")?.split(",").includes("username"))
        throw Error("profile_scope_not_granted");
      return Response.json({
        error: { code: "ok" },
        data: {
          user: {
            open_id: subject,
            display_name: "Owned generated TikTok creator",
          },
        },
      });
    }
    if (u.pathname === "/v2/post/publish/creator_info/query/") {
      creatorReads++;
      return Response.json({
        error: { code: "ok" },
        data: {
          creator_username: "owned_creator",
          creator_nickname: "Owned creator",
          privacy_level_options: ["PUBLIC_TO_EVERYONE"],
          comment_disabled: false,
          duet_disabled: true,
          stitch_disabled: false,
          max_video_post_duration_sec: 60,
        },
      });
    }
    if (u.pathname === "/v2/post/publish/video/init/") {
      const body = JSON.parse(String(init?.body));
      expect(body.source_info.source).toBe("PULL_FROM_URL");
      expect(body.post_info).toMatchObject({
        privacy_level: "PUBLIC_TO_EVERYONE",
        disable_comment: true,
        disable_duet: true,
        disable_stitch: true,
        is_aigc: true,
      });
      if (!expectedBytes)
        throw Error("actual_generated_source_required_before_pull");
      initializeBodies.push(body);
      const { GET } = await import("@/app/api/creative/provider-media/route");
      const response = await GET(new Request(body.source_info.video_url));
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect(bytes).toEqual(expectedBytes);
      pulls.push(bytes);
      return Response.json({
        error: { code: "ok" },
        data: { publish_id: publishId },
      });
    }
    if (u.pathname === "/v2/post/publish/status/fetch/") {
      expect(JSON.parse(String(init?.body))).toEqual({ publish_id: publishId });
      statusReads++;
      return Response.json({
        error: { code: "ok" },
        data:
          statusReads === 1
            ? {
                status: "PROCESSING_DOWNLOAD",
                downloaded_bytes: expectedBytes?.length ?? 0,
              }
            : {
                status: "PUBLISH_COMPLETE",
                publicaly_available_post_id: [publicId],
              },
      });
    }
    throw Error(`unowned_tiktok_endpoint:${u.pathname}`);
  };
  vi.stubGlobal("fetch", fetcher);
  return {
    fetch: fetcher,
    subject,
    publishId,
    publicId,
    calls,
    initializeBodies,
    pulls,
    get statusReads() {
      return statusReads;
    },
    get creatorReads() {
      return creatorReads;
    },
    expectSource(bytes: Uint8Array) {
      expectedBytes = new Uint8Array(bytes);
    },
  };
}

export async function connectGeneratedTikTokAccount(
  owner: DeletionWorkspace,
  subject: string,
) {
  const capacity = await import(
    "@/app/api/publishing/workspaces/[workspaceId]/connection-capacity/route"
  );
  const opening = await linkedData(
    await capacity.GET(linkedRequest(owner.id, "connection-capacity")),
  );
  await linkedData(
    await capacity.POST(
      linkedRequest(owner.id, "connection-capacity", {
        operationId: randomUUID(),
        expectedSnapshotSequence: opening.snapshotSequence,
        disclosureVersion: "current-publishing-connections-v1",
      }),
    ),
  );
  const { POST: start } = await import(
    "@/app/api/publishing/workspaces/[workspaceId]/connections/[provider]/route"
  );
  const begun = await linkedData(
    await start(
      linkedRequest(owner.id, "connections/tiktok", {
        mode: "connect",
        requestKey: randomUUID(),
      }),
    ),
  );
  const { GET: callback } = await import(
    "@/app/api/publishing/connections/tiktok/callback/route"
  );
  const state = new URL(begun.authorizationUrl).searchParams.get("state");
  if (!state) throw Error("actual_oauth_state_required");
  expect(
    (
      await callback(
        new Request(
          `${deletionOrigin}/api/publishing/connections/tiktok/callback?${new URLSearchParams({ state, code: "controlled-generated-code" })}`,
        ),
      )
    ).status,
  ).toBe(303);
  const { GET: candidates } = await import(
    "@/app/api/publishing/oauth/[workspaceId]/[flowId]/route"
  );
  const choices = await linkedData(
    await candidates(
      new Request(
        `${deletionOrigin}/api/publishing/oauth/${owner.id}/${begun.flowId}`,
      ),
    ),
  );
  const { POST: select } = await import(
    "@/app/api/publishing/oauth/[workspaceId]/[flowId]/select/route"
  );
  return await linkedData(
    await select(
      new Request(
        `${deletionOrigin}/api/publishing/oauth/${owner.id}/${begun.flowId}/select`,
        {
          method: "POST",
          headers: {
            origin: deletionOrigin,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            providerSubject: subject,
            expectedFlowRevision: choices.revision,
          }),
        },
      ),
    ),
  );
}
