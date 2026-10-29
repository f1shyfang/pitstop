import { describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type {
  MetaOAuthService,
  MetaOAuthStartMode,
  TrustedOAuthContext,
} from "../infrastructure/meta-oauth";
import {
  createMetaConnectionApplication,
  type MetaConnectionStore,
} from "./meta-connections";

const actor = {
  userId: "00000000-0000-4000-8000-000000000002",
  clerkUserId: "clerk-user",
  sessionId: "clerk-session",
} as Actor;
const workspaceId = "00000000-0000-4000-8000-000000000001";

describe("Advertising Meta connection application", () => {
  it("derives provider context only from the verified Actor and keeps caller intent closed", async () => {
    const start = vi.fn(
      async (context: TrustedOAuthContext, mode: MetaOAuthStartMode) => ({
        redirectUrl: `${context.workspaceId}:${mode.mode}`,
        expiresAt: new Date("2026-10-29T00:00:00Z"),
      }),
    );
    const callback = vi.fn(async () => ({
      status: "restart_required" as const,
    }));
    const selectAccount = vi.fn(async () => ({
      id: "safe-account",
      name: "Store",
      currency: "USD",
      timezone: "UTC",
    }));
    const oauth = {
      availability: () => ({ available: true }),
      start,
      callback,
      selectAccount,
    } as unknown as MetaOAuthService;
    const store = {
      async list() {
        return { items: [], nextCursor: null };
      },
      async pending() {
        return { items: [], nextCursor: null };
      },
      async disconnect() {
        return { state: "disconnected" };
      },
    } satisfies MetaConnectionStore;
    const application = createMetaConnectionApplication({ oauth, store });
    await application.start({
      actor,
      workspaceId,
      mode: {
        mode: "reconnect",
        connectionId: "00000000-0000-4000-8000-000000000003",
        expectedRevision: 4,
      },
    });
    expect(start).toHaveBeenCalledWith(
      {
        workspaceId,
        userId: actor.userId,
        clerkUserId: actor.clerkUserId,
        sessionId: actor.sessionId,
      },
      {
        mode: "reconnect",
        connectionId: "00000000-0000-4000-8000-000000000003",
        expectedRevision: 4,
      },
    );
    await application.select({
      actor,
      workspaceId,
      selectionId: "a".repeat(43),
    });
    expect(selectAccount).toHaveBeenCalledWith(
      {
        workspaceId,
        userId: actor.userId,
        clerkUserId: actor.clerkUserId,
        sessionId: actor.sessionId,
      },
      "a".repeat(43),
    );
  });

  it("forwards bounded, workspace-bound reads and disconnect revisions to the persistent store", async () => {
    const list = vi.fn(
      async (input: Parameters<MetaConnectionStore["list"]>[0]) => ({
        items: [
          {
            id: input.workspaceId,
            state: "connected",
            revision: 1,
            verifiedAt: null,
            readiness: "credential_ready" as const,
            reason: null,
            accountCount: 0,
          },
        ],
        nextCursor: null,
      }),
    );
    const pending = vi.fn(async () => ({ items: [], nextCursor: null }));
    const disconnect = vi.fn(
      async (input: Parameters<MetaConnectionStore["disconnect"]>[0]) => ({
        connectionId: input.connectionId,
        revision: input.expectedRevision + 1,
      }),
    );
    const application = createMetaConnectionApplication({
      oauth: {
        availability: () => ({ available: true }),
        start: async () => ({ redirectUrl: "", expiresAt: new Date() }),
        callback: async () => ({ status: "restart_required" }),
        selectAccount: async () => ({
          id: "",
          name: "",
          currency: "",
          timezone: "",
        }),
      } as unknown as MetaOAuthService,
      store: { list, pending, disconnect },
    });
    await application.list({
      actor,
      workspaceId,
      kind: "accounts",
      limit: 25,
      cursor: null,
      connectionId: null,
    });
    await application.pending({ actor, workspaceId, limit: 25, cursor: null });
    await application.disconnect({
      actor,
      workspaceId,
      connectionId: "00000000-0000-4000-8000-000000000003",
      expectedRevision: 2,
    });
    expect(list).toHaveBeenCalledWith({
      actor,
      workspaceId,
      kind: "accounts",
      limit: 25,
      cursor: null,
      connectionId: null,
    });
    expect(disconnect).toHaveBeenCalledWith({
      actor,
      workspaceId,
      connectionId: "00000000-0000-4000-8000-000000000003",
      expectedRevision: 2,
    });
  });

  it("reports unavailable configuration separately from a valid empty page", async () => {
    const application = createMetaConnectionApplication({
      oauth: {
        availability: () => ({ available: false }),
        start: async () => ({ redirectUrl: "", expiresAt: new Date() }),
        callback: async () => ({ status: "restart_required" }),
        selectAccount: async () => ({
          id: "",
          name: "",
          currency: "",
          timezone: "",
        }),
      } as unknown as MetaOAuthService,
      store: {
        async list() {
          return { items: [], nextCursor: null };
        },
        async pending() {
          return { items: [], nextCursor: null };
        },
        async disconnect() {
          return { state: "disconnected" };
        },
      },
    });
    await expect(
      application.list({
        actor,
        workspaceId,
        kind: "connections",
        limit: 25,
        cursor: null,
        connectionId: null,
      }),
    ).resolves.toEqual({
      items: [],
      nextCursor: null,
      configuration: "unavailable",
    });
    await expect(
      application.pending({ actor, workspaceId, limit: 25, cursor: null }),
    ).resolves.toEqual({
      items: [],
      nextCursor: null,
      configuration: "unavailable",
    });
    await expect(
      application.select({
        actor,
        workspaceId,
        selectionId: "a".repeat(43),
      }),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE", status: 503 });
  });

  it("keeps an empty connection list distinct from unavailable setup", async () => {
    const application = createMetaConnectionApplication({
      oauth: {
        availability: () => ({ available: true }),
        start: async () => ({ redirectUrl: "", expiresAt: new Date() }),
        callback: async () => ({ status: "restart_required" }),
        selectAccount: async () => ({
          id: "",
          name: "",
          currency: "",
          timezone: "",
        }),
      } as unknown as MetaOAuthService,
      store: {
        async list() {
          return { items: [], nextCursor: null };
        },
        async pending() {
          return { items: [], nextCursor: null };
        },
        async disconnect() {
          return { state: "disconnected" };
        },
      },
    });
    await expect(
      application.list({
        actor,
        workspaceId,
        kind: "connections",
        limit: 25,
        cursor: null,
        connectionId: null,
      }),
    ).resolves.toEqual({
      items: [],
      nextCursor: null,
      configuration: "configured",
    });
  });
});
