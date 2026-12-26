import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import { describe, expect, it, vi } from "vitest";
import { closeDb, getDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  capabilities,
  isolated,
  nativeEnabled,
  request,
  response,
  signIn,
  tenant,
} from "./retrieval-runtime.postgres.test";

type Tenant = Awaited<ReturnType<typeof tenant>>;
// Load the server routes after the fixture has installed its Clerk session.
async function step() {
  const { runSocialBatch } = await import(
    "@/modules/creative/social-posts/infrastructure/social-worker"
  );
  return runSocialBatch(serviceCapabilityForCli("creative.jobs.run"), 2);
}

async function preparation(t: Tenant) {
  const { socialCommand } = await import(
    "@/modules/creative/social-posts/presentation/commands"
  );
  const brief = await t.command("create", "", {
    operationId: randomUUID(),
    fields: {
      platform: t.platform,
      subject: { brandId: t.brandId, productId: null, speakerId: null },
      topic: "tools",
      audience: "makers",
      objective: "teach",
      takeaway: "start small",
    },
  });
  const operationId = randomUUID();
  const input = {
    operationId,
    briefRevision: brief.revision,
    mode: "brand_only",
    briefProcessing: "allowed",
    exclusions: [],
  };
  return {
    operationId,
    quote: () => t.command("preparationQuote", brief.id, input),
    submit: (quoteId: string) =>
      t.command("prepare", brief.id, { operationId, quoteId, consent: true }),
    deniedQuote: () =>
      socialCommand("preparationQuote")(
        request("quote", { workspaceId: t.workspaceId, ...input }),
        { params: Promise.resolve({ id: brief.id }) },
      ),
  };
}

async function financialState(db: Sql) {
  const [row] = await db`select
    (select count(*)::int from billing_quotes) quotes,
    (select count(*)::int from billing_operations) operations,
    (select count(*)::int from billing_ledger) entries,
    (select count(*)::int from creative_social_text_operations) jobs,
    (select count(*)::int from creative_social_attempt_receipts) attempts,
    (select count(*)::int from creative_social_delivery_receipts) receipts,
    (select sum(reserved)::int from billing_credit_lots) reserved,
    (select sum(captured)::int from billing_credit_lots) captured`;
  return row;
}

describe.runIf(nativeEnabled)("social production boundaries", () => {
  it("boots through the authenticated shared runner, isolates mode stops and renews failed checks after restart", async () => {
    await isolated(true, async (db, transport) => {
      const t = await tenant(db, "x", { cold: true });
      const { workspaceId } = t;
      const { POST } = await import("@/app/api/internal/creative/runner/route");
      const post = (token: string) =>
        POST(
          new Request("https://social.test/api/internal/creative/runner", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ limit: 2 }),
          }),
        );
      expect((await capabilities(workspaceId)).status).toBe(503);
      expect((await post(randomUUID())).status).toBe(401);
      expect(await db`select 1 from creative_social_health`).toHaveLength(0);
      expect((await post(process.env.INTERNAL_JOB_TOKEN ?? "")).status).toBe(
        200,
      );
      // Check operational health separately from per-tenant example eligibility.
      const { socialServices } = await import(
        "@/modules/creative/social-posts/infrastructure/runtime"
      );
      const { socialModeHealth } = await import(
        "@/modules/creative/social-posts/infrastructure/readiness"
      );
      const { policy } = socialServices("x");
      const health = (mode: "brand_only" | "rag") =>
        getDb().transaction((tx) =>
          socialModeHealth(tx, workspaceId, "x", mode, policy),
        );
      expect(await health("brand_only")).not.toBeNull();
      expect(await health("rag")).not.toBeNull();
      const before = await financialState(db);
      const clocks = () =>
        db`select * from creative_social_health order by deployment_id`;
      const initial = await clocks();
      for (let n = 0; n < 2; n++) {
        const result = await capabilities(workspaceId);
        expect(result.headers.get("cache-control")).toBe("private, no-store");
        expect(await result.json()).toEqual({
          available: true,
          modes: ["brand_only"],
        });
      }
      expect(await clocks()).toEqual(initial);
      expect(await financialState(db)).toEqual(before);

      vi.stubEnv("DATASET_MAX_AI_CALLS", "0");
      await step();
      vi.stubEnv("DATASET_MAX_AI_CALLS", "10");
      expect(await health("rag")).toBeNull();
      expect(await health("brand_only")).not.toBeNull();
      await closeDb();
      await step();
      expect(await health("rag")).not.toBeNull();
      await db`update creative_social_rollouts set brand_only=false where workspace_id=${workspaceId}`;
      expect(await health("brand_only")).toBeNull();
      expect(await health("rag")).not.toBeNull();
      await db`update creative_social_rollouts set brand_only=true,rag=false where workspace_id=${workspaceId}`;
      await step();
      expect(await health("rag")).toBeNull();
      expect((await capabilities(workspaceId)).status).toBe(200);
      expect(await financialState(db)).toEqual(before);
      expect(transport).not.toHaveBeenCalled();
    });
  }, 60000);

  it("enforces owner-granted read, write and generate independently before spend and confirmation", async () => {
    await isolated(false, async (db, transport) => {
      const t = await tenant(db, "x", { textOnly: true });
      const { workspaceId, actorId } = t;
      const { POST: grant } = await import(
        "@/app/api/identity/social-permissions/route"
      );
      const { socialCommand } = await import(
        "@/modules/creative/social-posts/presentation/commands"
      );
      let version = 1;
      const change = async (
        read: boolean,
        write: boolean,
        generate: boolean,
      ) => {
        const result = await grant(
          new Request(
            `https://social.test/api/identity/social-permissions?workspaceId=${workspaceId}`,
            {
              method: "POST",
              headers: {
                origin: "https://social.test",
                "sec-fetch-site": "same-origin",
                "content-type": "application/json",
              },
              body: JSON.stringify({
                actorId,
                expectedVersion: version,
                read,
                write,
                generate,
              }),
            },
          ),
        );
        expect(result.status).toBe(200);
        version++;
      };
      signIn(null);
      expect((await capabilities(workspaceId)).status).toBe(401);
      signIn(t.clerkId);
      await change(false, true, false);
      const job = await preparation(t);
      for (const read of [false, true]) {
        await change(read, true, !read);
        expect((await capabilities(workspaceId)).status).toBe(403);
        expect((await job.deniedQuote()).status).toBe(403);
      }
      expect(await financialState(db)).toMatchObject({
        quotes: 0,
        operations: 0,
        entries: 0,
        jobs: 0,
      });
      expect(transport).not.toHaveBeenCalled();

      await change(true, false, true);
      expect((await capabilities(workspaceId)).status).toBe(200);
      const ticket = await job.quote();
      await job.submit(ticket.quoteId);
      transport.mockResolvedValueOnce(response("prepare"));
      await step();
      const preview = await t.command("preview", job.operationId, {});
      const confirmed = await socialCommand("confirm")(
        request("confirm", {
          workspaceId,
          operationId: randomUUID(),
          signature: preview.signature,
          confirmed: true,
        }),
        { params: Promise.resolve({ id: preview.previewId }) },
      );
      expect(confirmed.status).toBe(403);
      expect(
        await db`select 1 from creative_social_contexts where stage='confirmed'`,
      ).toHaveLength(0);
      await change(false, false, false);
      const denied = await socialCommand("status")(
        request("status", { workspaceId }, "GET"),
        { params: Promise.resolve({ id: job.operationId }) },
      );
      expect(denied.status).toBe(403);
      expect(transport).toHaveBeenCalledTimes(1);
    });
  }, 60000);

  it("fences competing workers and settles a replayed preparation once across reconnects", async () => {
    await isolated(false, async (db, transport) => {
      const t = await tenant(db, "x", { textOnly: true });
      const job = await preparation(t);
      const ticket = await job.quote();
      const first = await job.submit(ticket.quoteId);
      await closeDb();
      expect(await job.submit(ticket.quoteId)).toEqual(first);
      expect(await financialState(db)).toMatchObject({
        quotes: 1,
        operations: 1,
        entries: 1,
        jobs: 1,
        reserved: 1,
        captured: 0,
      });
      // Hold the local provider response until a second real dispatcher
      // has inspected the committed lease and submission intent.
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      transport.mockImplementationOnce(async () => {
        await gate;
        return response("prepare");
      });
      const worker = step();
      try {
        await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1), {
          timeout: 10000,
        });
        expect((await step()).claimed).toBe(0);
        expect(
          await db`select 1 from creative_social_attempt_receipts where outcome='submission_intent'`,
        ).toHaveLength(1);
      } finally {
        release();
        await worker;
      }
      await closeDb();
      await Promise.all([step(), step()]);
      const before = await financialState(db);
      expect(before).toMatchObject({
        quotes: 1,
        operations: 1,
        entries: 2,
        jobs: 1,
        receipts: 1,
        reserved: 0,
        captured: 1,
      });
      expect(
        await db`select event_kind,units::int from billing_ledger where account_id=${t.account} order by event_kind`,
      ).toEqual([
        { event_kind: "captured", units: 1 },
        { event_kind: "reserve", units: 1 },
      ]);
      expect(await job.submit(ticket.quoteId)).toMatchObject({
        phase: "completed",
      });
      expect(
        await t.command("status", job.operationId, {}, "GET"),
      ).toMatchObject({ phase: "completed" });
      expect((await capabilities(t.workspaceId)).status).toBe(200);
      expect(await financialState(db)).toEqual(before);
      expect(transport).toHaveBeenCalledTimes(1);
    });
  }, 60000);
});
