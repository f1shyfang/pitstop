/** Reuses the linked-draft native fixture's actual default OAuth producer path,
 * without generating Creative media or seeding connected account/receipt rows.
 * All provider traffic is confined to this exact controlled token/channel pair. */
import { randomBytes, randomUUID } from "node:crypto";
import { expect, vi } from "vitest";
import { requireActor } from "@/lib/auth/actor";
import { createDefaultPilotOAuthConnections } from "@/modules/publishing/infrastructure/pilot-oauth-runtime";

export async function connectManualPlanningYouTube(workspaceId: string) {
  vi.stubEnv("GOOGLE_CLIENT_ID", "owned-planning-client");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "owned-planning-secret");
  vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "planning-v1");
  vi.stubEnv(
    "PUBLISHING_KEYRING_KEYS",
    JSON.stringify({ "planning-v1": randomBytes(32).toString("base64") }),
  );
  const subject = `owned-planning-${randomUUID()}`;
  const calls: string[] = [];
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method =
      init?.method ?? (input instanceof Request ? input.method : "GET");
    calls.push(`${method} ${url.origin}${url.pathname}`);
    if (
      method === "POST" &&
      url.origin === "https://oauth2.googleapis.com" &&
      url.pathname === "/token"
    )
      return Response.json({
        access_token: "owned-planning-private-token",
        expires_in: 3600,
        scope:
          "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
      });
    if (
      method === "GET" &&
      url.origin === "https://www.googleapis.com" &&
      url.pathname === "/youtube/v3/channels"
    )
      return Response.json({
        items: [{ id: subject, snippet: { title: "Owned Planning channel" } }],
      });
    throw new Error(
      `external_http_forbidden:${method}:${url.origin}${url.pathname}`,
    );
  };
  vi.stubGlobal("fetch", transport);
  const actor = await requireActor();
  const api = createDefaultPilotOAuthConnections();
  const opening = await api.opening(actor, workspaceId);
  if (!opening.snapshotSequence)
    throw new Error("actual_publishing_opening_required");
  if (opening.state === "unavailable") {
    await api.recoverOpening(actor, workspaceId, {
      operationId: randomUUID(),
      expectedSnapshotSequence: opening.snapshotSequence,
      disclosureVersion: "current-publishing-connections-v1",
    });
  }
  expect(await api.opening(actor, workspaceId)).toMatchObject({
    state: "verified",
    used: "0",
    held: "0",
  });
  const started = await api.start(actor, workspaceId, "youtube", {
    mode: "connect",
    requestKey: randomUUID(),
  });
  const state = new URL(started.authorizationUrl).searchParams.get("state");
  if (!state) throw new Error("actual_oauth_state_required");
  await api.callback(actor, "youtube", {
    state,
    code: "controlled-planning-code",
  });
  const candidates = await api.candidates(actor, workspaceId, started.flowId);
  const connected = await api.select(actor, workspaceId, started.flowId, {
    providerSubject: subject,
    expectedFlowRevision: candidates.revision,
  });
  expect(calls).toEqual([
    "POST https://oauth2.googleapis.com/token",
    "GET https://www.googleapis.com/youtube/v3/channels",
  ]);
  return { accountId: connected.accountId, calls };
}
