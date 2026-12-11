/** Genuine default OAuth producers; only identity transport and provider HTTP are controlled. */
import { randomBytes, randomUUID } from "node:crypto";
import { expect, vi } from "vitest";
import { requireActor } from "@/lib/auth/actor";
import type { ResearchFixture } from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { createDefaultPilotOAuthConnections } from "./pilot-oauth-runtime";
export const paginationOrigin = "http://localhost:3107";
export function configurePaginationTransport() {
  let subject = "",
    calls = 0;
  vi.stubEnv("APP_ORIGIN", paginationOrigin);
  vi.stubEnv("GOOGLE_CLIENT_ID", "owned-pagination-client");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "owned-pagination-secret");
  vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "pagination-v1");
  vi.stubEnv(
    "PUBLISHING_KEYRING_KEYS",
    JSON.stringify({ "pagination-v1": randomBytes(32).toString("base64") }),
  );
  vi.stubEnv(
    "INTERNAL_JOB_SCOPES",
    "publishing.jobs.run,intelligence.jobs.run",
  );
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const u = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    calls++;
    if (u.origin === "https://oauth2.googleapis.com" && u.pathname === "/token")
      return Response.json({
        access_token: `owned-private-${randomUUID()}`,
        expires_in: 3600,
        scope:
          "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
      });
    if (
      u.origin === "https://www.googleapis.com" &&
      u.pathname === "/youtube/v3/channels"
    )
      return Response.json({
        items: [
          {
            id: subject,
            snippet: { title: "Same immutable paging display name" },
          },
        ],
      });
    if (
      u.origin === "https://oauth2.googleapis.com" &&
      u.pathname === "/revoke"
    )
      return new Response(null, { status: 200 });
    throw Error(`external_http_forbidden:${u.origin}${u.pathname}`);
  });
  return {
    subject(value: string) {
      subject = value;
    },
    calls: () => calls,
  };
}
export async function paginationOwner(
  h: ResearchFixture,
  bindActor: (id: string) => void,
) {
  const f = await h.ownerFixture();
  bindActor(f.actor.clerkUserId);
  const actor = await requireActor();
  const api = createDefaultPilotOAuthConnections();
  const opening = await api.opening(actor, f.workspaceId);
  if (!opening.snapshotSequence)
    throw Error("actual_opening_sequence_required");
  await api.recoverOpening(actor, f.workspaceId, {
    operationId: randomUUID(),
    expectedSnapshotSequence: opening.snapshotSequence,
    disclosureVersion: "current-publishing-connections-v1",
  });
  return { ...f, actor, api };
}
function state(url: string) {
  const value = new URL(url).searchParams.get("state");
  if (!value) throw Error("actual_oauth_state_required");
  return value;
}
export async function paginationConnect(
  owner: Awaited<ReturnType<typeof paginationOwner>>,
  transport: ReturnType<typeof configurePaginationTransport>,
  subject: string,
  command: Record<string, unknown> = { mode: "connect" },
) {
  transport.subject(subject);
  const started = await owner.api.start(
    owner.actor,
    owner.workspaceId,
    "youtube",
    { ...command, requestKey: randomUUID() },
  );
  await owner.api.callback(owner.actor, "youtube", {
    state: state(started.authorizationUrl),
    code: "owned-controlled-code",
  });
  const choices = await owner.api.candidates(
    owner.actor,
    owner.workspaceId,
    started.flowId,
  );
  const result = await owner.api.select(
    owner.actor,
    owner.workspaceId,
    started.flowId,
    { providerSubject: subject, expectedFlowRevision: choices.revision },
  );
  expect(result.accountId).toMatch(/^[0-9a-f-]{36}$/);
  return { ...result, subject, flowId: started.flowId };
}
export async function paginationDisconnect(
  h: ResearchFixture,
  owner: Awaited<ReturnType<typeof paginationOwner>>,
  accountId: string,
) {
  const [account] =
    await h.client`SELECT revision::text FROM publishing_accounts WHERE workspace_id=${owner.workspaceId} AND id=${accountId}`;
  if (!account) throw Error("actual_account_required");
  const result = await owner.api.disconnect(
    owner.actor,
    owner.workspaceId,
    accountId,
    { requestKey: randomUUID(), expectedAccountRevision: account.revision },
  );
  expect(result.localAccessRevoked).toBe(true);
}
/** Observe the delegated real SELECT and its real result; never replace query results. */
export function observePaginationSelects(repositoryPrototype: object) {
  const prototype = repositoryPrototype as { accountRows(): object };
  const actual = prototype.accountRows;
  const observations: { sql: string; params: unknown[]; rows: number }[] = [];
  function observed(builder: object): object {
    return new Proxy(builder, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (property === "then") {
          return (
            resolve: (value: unknown[]) => unknown,
            reject: (cause: unknown) => unknown,
          ) => {
            const query = (
              target as { toSQL(): { sql: string; params: unknown[] } }
            ).toSQL();
            return Promise.resolve(target as PromiseLike<unknown[]>)
              .then((rows) => {
                observations.push({ ...query, rows: rows.length });
                return rows;
              })
              .then(resolve, reject);
          };
        }
        if (typeof value === "function")
          return (...args: unknown[]) => {
            const result: unknown = Reflect.apply(value, target, args);
            return result && typeof result === "object" && "toSQL" in result
              ? observed(result)
              : result;
          };
        return value;
      },
    });
  }
  const spy = vi
    .spyOn(prototype, "accountRows")
    .mockImplementation(function (this: { accountRows(): object }) {
      return observed(actual.call(this));
    });
  return { observations, restore: () => spy.mockRestore() };
}
