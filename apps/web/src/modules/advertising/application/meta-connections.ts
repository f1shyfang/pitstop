import type { Actor } from "@/lib/auth/actor";
import { IdentityError } from "@/lib/api/errors";
import type { MetaOAuthCallbackResult, MetaOAuthService, MetaOAuthStartMode } from "../infrastructure/meta-oauth";

export type MetaConnectionReadiness = "credential_ready" | "reconnect_required" | "not_connected";
export type MetaConnectionDto = Readonly<{
  id: string;
  state: string;
  revision: number;
  verifiedAt: string | null;
  readiness: MetaConnectionReadiness;
  reason: string | null;
  accountCount: number;
}>;
export type MetaAccountDto = Readonly<{ id: string; connectionId: string; name: string; currency: string; timezone: string; state: string; revision: number; verifiedAt: string }>;
export type MetaPendingSelectionDto = Readonly<{ id: string; selectionId: string; connectionId: string; name: string; currency: string; timezone: string; accountStatus: number; expiresAt: string }>;
export type MetaConnectionPage<T> = Readonly<{ items: T[]; nextCursor: string | null }>;

export type MetaConnectionStore = Readonly<{
  list(input: { actor: Actor; workspaceId: string; kind: "connections" | "accounts"; limit: number; cursor: string | null; connectionId: string | null }): Promise<MetaConnectionPage<MetaConnectionDto | MetaAccountDto>>;
  pending(input: { actor: Actor; workspaceId: string; limit: number; cursor: string | null }): Promise<MetaConnectionPage<MetaPendingSelectionDto>>;
  disconnect(input: { actor: Actor; workspaceId: string; connectionId: string; expectedRevision: number }): Promise<unknown>;
}>;

export type MetaConnectionService = Readonly<{
  list(input: { actor: Actor; workspaceId: string; kind: "connections" | "accounts"; limit: number; cursor: string | null; connectionId: string | null }): Promise<MetaConnectionPage<MetaConnectionDto | MetaAccountDto>>;
  pending(input: { actor: Actor; workspaceId: string; limit: number; cursor: string | null }): Promise<MetaConnectionPage<MetaPendingSelectionDto>>;
  start(input: { actor: Actor; workspaceId: string; mode: MetaOAuthStartMode }): Promise<{ redirectUrl: string; expiresAt: Date }>;
  callback(input: { actor: Actor; workspaceId: string; requestUrl: string; state: string; code?: string; providerError?: string }): Promise<MetaOAuthCallbackResult>;
  select(input: { actor: Actor; workspaceId: string; selectionId: string }): Promise<unknown>;
  disconnect(input: { actor: Actor; workspaceId: string; connectionId: string; expectedRevision: number }): Promise<unknown>;
}>;

export function createMetaConnectionApplication(input: {
  oauth: MetaOAuthService;
  store: MetaConnectionStore;
}): MetaConnectionService {
  return {
    list: (request) => input.store.list(request),
    pending: (request) => input.store.pending(request),
    async start({ actor, workspaceId, mode }) {
      if (!input.oauth.availability().available) throw new IdentityError("PROVIDER_UNAVAILABLE", "Meta connection is not configured.", 503);
      const context = trustedContext(actor, workspaceId);
      return input.oauth.start(context, mode);
    },
    async callback({ actor, workspaceId, requestUrl, state, code, providerError }) {
      return input.oauth.callback({ context: trustedContext(actor, workspaceId), requestUrl, state, code, providerError });
    },
    async select({ actor, workspaceId, selectionId }) {
      return input.oauth.selectAccount(trustedContext(actor, workspaceId), selectionId);
    },
    disconnect: (request) => input.store.disconnect(request),
  };
}

function trustedContext(actor: Actor, workspaceId: string) {
  return { workspaceId, userId: actor.userId, clerkUserId: actor.clerkUserId, sessionId: actor.sessionId };
}
