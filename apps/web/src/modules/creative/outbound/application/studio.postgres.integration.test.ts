// @vitest-environment jsdom

import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { URL } from "node:url";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { createElement } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { createBillingIdentityRuntime } from "@/modules/billing/infrastructure/identity-runtime";
import { userId } from "@/modules/identity/domain/ids";
import { OutboundStudio } from "../client/outbound-studio";
import type { Brief, Mode, Prospect } from "../domain/model";
import { digest } from "../infrastructure/drafts";
import { action, type OutboundBilling } from "./billing";
import type { OutboundFixture } from "./provider";
import { createOutboundStudio } from "./service";
import { createOutboundWorker } from "./worker";

const control = process.env.OUTBOUND_TEST_DATABASE_URL;
const brief: Brief = {
  sender: "Parker",
  offer: "Release notes",
  cta: "Compare notes?",
  audience: "Engineering",
  tone: "direct",
  language: "en",
  facts: [],
};
const prospect: Prospect = {
  name: "Riley",
  role: "Engineer",
  company: "Example",
  facts: [],
};
const fixture: OutboundFixture = {
  version: "fixture-1",
  generate: async ({ mode }) => ({
    conflicts: [],
    candidates: (mode === "connection_request"
      ? ["note", "note", "note"]
      : ["initial", "follow_up_1", "follow_up_2"]
    ).map((slot, i) => ({
      slot,
      text: `Compare notes about release ${i + 1}?`,
      factIds: [],
    })),
  }),
  review: ({ message }) => ({
    conflicts: [],
    mappings: [],
    findings: message?.text.includes("sales")
      ? [
          {
            id: "claim",
            code: "unsupported",
            severity: "blocking",
            message: "No sales evidence.",
          },
        ]
      : [],
  }),
};

describe.skipIf(!control)("outbound Studio on disposable PostgreSQL", () => {
  const name = `test_outbound_${randomUUID().replaceAll("-", "")}`;
  let admin: postgres.Sql, client: postgres.Sql, db: AppDb;
  let created = false;
  beforeAll(async () => {
    const url = new URL(control ?? "");
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      url.hostname !== "127.0.0.1" ||
      !url.port ||
      url.search ||
      url.hash ||
      url.pathname !== "/test_outbound_pilot"
    )
      throw new Error(
        "Use the isolated local test_outbound_pilot control database",
      );
    admin = postgres(url.href, { max: 1, onnotice: () => {} });
    await admin`create database ${admin(name)} template template0`;
    created = true;
    url.pathname = `/${name}`;
    client = postgres(url.href, { max: 6, onnotice: () => {}, prepare: false });
    db = drizzle(client, { schema });
    await migrate(db, {
      migrationsFolder: resolve(process.cwd(), "drizzle"),
    });
    const catalog = {
      features: { outbound: true },
      pricedActions: { [action]: { feature: "outbound", units: "2" } },
    };
    await client`insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at) values('fixture',${JSON.stringify(catalog)}::text::jsonb,'test','test',now(),now())`;
  }, 60000);
  afterAll(async () => {
    await client?.end();
    if (created) await admin`drop database ${admin(name)}`;
    await admin?.end();
  });

  async function tenant(overrides: Partial<OutboundFixture> = {}) {
    const workspaceId = randomUUID(),
      account = randomUUID(),
      owner = randomUUID(),
      member = randomUUID();
    const actor = {
      userId: userId(member),
      clerkUserId: `user_${member}`,
      sessionId: "test",
    } as Actor;
    await client.begin(async (t) => {
      await t`insert into users(id,clerk_user_id) values(${owner},${`user_${owner}`}),(${member},${actor.clerkUserId})`;
      await t`insert into identity_workspaces(id,name,owner_user_id) values(${workspaceId},'Outbound',${owner})`;
      await t`insert into identity_memberships(workspace_id,user_id) values(${workspaceId},${owner}),(${workspaceId},${member})`;
      await t`insert into billing_accounts(id,owner_actor_id) values(${account},${owner})`;
      await t`insert into billing_workspace_links(account_id,workspace_id,ownership_version,state) values(${account},${workspaceId},${owner},'active')`;
      await t`insert into billing_subscriptions(account_id,provider,status,catalog_version,paid_period_start,paid_period_end) values(${account},'test','active','fixture',now()-interval '1 day',now()+interval '1 day')`;
      await t`insert into billing_credit_lots(account_id,origin_kind,origin_key,grant_period,units,available) values(${account},'subscription','test','period',100,100)`;
    });
    const identity = createBillingIdentityRuntime({
      database: () => db,
      actor: async () => actor,
    }).consumer;
    const billing: OutboundBilling = {
      identity,
      async quote(tx, scope, payload) {
        const context = await identity.resolveAuthorizedContext(tx, scope);
        const link = await identity.authorization.lockAuthorizedBillingScope(
          tx,
          context,
        );
        await identity.authorization.assertEntitled(
          tx,
          context,
          action,
          "fixture",
        );
        const id = randomUUID(),
          expiresAt = new Date(Date.now() + 60000).toISOString();
        await tx.execute(sql`insert into billing_quotes(id,account_id,workspace_id,link_id,actor_id,action,input_hash,catalog_version,units,expires_at)
            values(${id},${link.accountId},${workspaceId},${link.linkId},${member},${action},${digest(payload)},'fixture',2,${expiresAt})`);
        return { id, units: "2", catalog: "fixture", expiresAt };
      },
    };
    const local = { ...fixture, ...overrides };
    const studio = createOutboundStudio(db, actor, workspaceId, billing, local);
    const worker = createOutboundWorker(db, billing, local);
    const ownerStudio = createOutboundStudio(
      db,
      { ...actor, userId: userId(owner), clerkUserId: `user_${owner}` },
      workspaceId,
      billing,
      local,
    );
    const draft = async (mode: Mode = "connection_request") => {
      const context = await studio.prepare(brief, prospect);
      return (await studio.confirm(context.id, context.reviewVersion, mode))
        .draft;
    };
    const credits = async () =>
      (
        await client`select available::int,reserved::int,captured::int from billing_credit_lots where account_id=${account}`
      )[0];
    const revoke = () =>
      client`delete from identity_memberships where workspace_id=${workspaceId} and user_id=${member}`;
    return {
      studio,
      ownerStudio,
      worker,
      draft,
      credits,
      revoke,
      workspaceId,
      member,
      account,
    };
  }

  it("serializes duplicate admission, dispatch and review, then exports one explicitly accepted edit", async () => {
    const generate = vi.fn(fixture.generate),
      review = vi.fn(fixture.review);
    const { studio, worker, draft, credits } = await tenant({
      generate,
      review,
    });
    const { id, version } = await draft();
    const quote = await studio.quote(id, version);
    const key = randomUUID();
    await expect(
      studio.submit(id, version, quote, key, false),
    ).rejects.toThrow();
    await expect(
      studio.submit(id, version, { ...quote, units: "1" }, key, true),
    ).rejects.toThrow();
    const submit = () => studio.submit(id, version, quote, key, true);
    const [job, replay] = await Promise.all([submit(), submit()]);
    expect(replay).toBe(job);
    expect(await credits()).toEqual({
      available: 98,
      reserved: 2,
      captured: 0,
    });
    await Promise.all([worker(job), worker(job)]);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(await submit()).toBe(job);
    expect(await credits()).toEqual({
      available: 98,
      reserved: 0,
      captured: 2,
    });
    const loaded = await studio.read(id);
    expect(loaded.choices).toHaveLength(3);
    expect(loaded.draft.selected).toEqual({});
    const selected = await studio.select(
      id,
      loaded.draft.version,
      loaded.choices[0].id,
    );
    const edited = await studio.edit(
      id,
      selected.draft.version,
      "note",
      " Hi Riley!\r\nCompare notes?  ",
    );
    const v = edited.draft.version;
    const validate = () => studio.validate(id, v, "note");
    const [a, b] = await Promise.all([validate(), validate()]);
    expect(a).toEqual(b);
    expect(review).toHaveBeenCalledTimes(2);
    await expect(studio.export(id, v)).rejects.toThrow();
    const accepted = await studio.accept(id, v, "note", a.id, []);
    expect(await studio.export(id, accepted.draft.version)).toEqual(
      " Hi Riley!\nCompare notes?  ",
    );
    await expect(studio.edit(id, v, "note", "stale")).rejects.toThrow();
    const changed = await studio.edit(
      id,
      accepted.draft.version,
      "note",
      "Increase sales",
    );
    const blocked = await studio.validate(id, changed.draft.version, "note");
    expect(blocked.status).toEqual("block");
    await expect(
      studio.accept(id, changed.draft.version, "note", blocked.id, []),
    ).rejects.toThrow();
    await expect(studio.export(id, changed.draft.version)).rejects.toThrow();
  }, 60000);
  it("invalidates downstream decisions after a sequence edit and preserves exact approved order", async () => {
    const { studio, worker, draft } = await tenant();
    const { id, version } = await draft("existing_connection");
    const quote = await studio.quote(id, version);
    const job = await studio.submit(id, version, quote, randomUUID(), true);
    await worker(job);
    let view = await studio.read(id);
    const slots = ["initial", "follow_up_1", "follow_up_2"] as const;
    const ordered = slots.map((slot) =>
      view.choices.find((c) => c.slot === slot),
    );
    for (const choice of ordered) {
      if (!choice) throw new Error("Missing sequence step");
      view = await studio.select(id, view.draft.version, choice.id);
      const check = await studio.validate(id, view.draft.version, choice.slot);
      view = await studio.accept(
        id,
        view.draft.version,
        choice.slot,
        check.id,
        [],
      );
      expect(await studio.export(id, view.draft.version, choice.slot)).toBe(
        choice.text,
      );
    }
    expect(await studio.export(id, view.draft.version)).toEqual(
      ordered.map((r) => r?.text).join("\n\n"),
    );
    const edited = await studio.edit(
      id,
      view.draft.version,
      "initial",
      "New opening",
    );
    expect(edited.draft.acceptances).toEqual({});
    expect(edited.checks).toEqual({});
    await expect(studio.export(id, edited.draft.version)).rejects.toThrow();
  });

  it("denies unrelated workspace access, cross-draft quotes, expired quotes and disabled plans", async () => {
    const { studio, draft, account, credits } = await tenant();
    const other = await tenant();
    const { id, version } = await draft();
    const second = await draft();
    await expect(other.studio.read(id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const quote = await studio.quote(id, version);
    await expect(
      studio.submit(second.id, second.version, quote, randomUUID(), true),
    ).rejects.toThrow();
    await client`update billing_quotes set expires_at=now()-interval '1 second' where id=${quote.id}`;
    await expect(
      studio.submit(id, version, quote, randomUUID(), true),
    ).rejects.toThrow();
    await client`update billing_accounts set financial_hold=true where id=${account}`;
    await expect(studio.quote(id, version)).rejects.toThrow();
    expect(await credits()).toEqual({
      available: 100,
      reserved: 0,
      captured: 0,
    });
  });

  it("blocks contradictory assertions before any reviewer call", async () => {
    const review = vi.fn(fixture.review);
    const { studio } = await tenant({ review });
    const facts = ["Sydney", "Toronto"].map((text) => ({
      id: randomUUID(),
      subject: "recipient",
      attribute: "office",
      text,
      classification: "confirmed" as const,
    }));
    const context = await studio.prepare(brief, { ...prospect, facts });
    expect(context.status).toBe("blocked");
    expect(review).not.toHaveBeenCalled();
    await expect(
      studio.confirm(context.id, 1, "connection_request"),
    ).rejects.toThrow();
  });

  it.each([
    "cancel",
    "revoke",
    "rejoin",
    "edit",
    "expire",
    "shortened lease",
  ] as const)(
    "fences an in-flight result after %s, releases once and never redispatches",
    async (reason) => {
      const started = Promise.withResolvers<void>();
      const deliver = Promise.withResolvers<void>();
      const generate = vi.fn<OutboundFixture["generate"]>(async (input) => {
        started.resolve();
        await deliver.promise;
        return fixture.generate(input);
      });
      const { studio, draft, worker, revoke, credits, member, workspaceId } =
        await tenant({ generate });
      const { id, version } = await draft();
      const quote = await studio.quote(id, version);
      const job = await studio.submit(id, version, quote, randomUUID(), true);
      const running = worker(job);
      await Promise.race([started.promise, running]);
      try {
        if (reason === "cancel") await studio.cancel(job);
        if (reason === "revoke" || reason === "rejoin") {
          await revoke();
          await expect(studio.read(id)).rejects.toMatchObject({
            code: "NOT_FOUND",
          });
          if (reason === "rejoin")
            await client`insert into identity_memberships(workspace_id,user_id) values(${workspaceId},${member})`;
        }
        if (reason === "edit")
          await studio.edit(id, version, "note", "Keep my edit");
        if (reason === "expire" || reason === "shortened lease") {
          await client`update outbound_jobs set lease_until=now()-interval '1 second' where id=${job}`;
          if (reason === "expire") await worker(job);
        }
      } finally {
        deliver.resolve();
        await running;
      }
      await worker(job);
      expect(generate).toHaveBeenCalledTimes(1);
      expect(await credits()).toEqual({
        available: 100,
        reserved: 0,
        captured: 0,
      });
      expect(
        await client`select id from outbound_message_revisions where draft_id=${id} and provenance='generated'`,
      ).toHaveLength(0);
      expect(
        await client`select id from outbound_staging where job_id=${job}`,
      ).toHaveLength(0);
      expect(
        await client`select state from outbound_jobs where id=${job}`,
      ).toMatchObject([{ state: "cancelled" }]);
    },
  );

  it("rejects unsupported output and drops revoked work before dispatch", async () => {
    const generate = vi.fn(async () => ({
      conflicts: [],
      candidates: [{ slot: "note", text: "Only one", factIds: [] }],
    }));
    const { studio, draft, credits, revoke, worker } = await tenant({
      generate,
    });
    const { id, version } = await draft();
    const submit = async () =>
      studio.submit(
        id,
        version,
        await studio.quote(id, version),
        randomUUID(),
        true,
      );
    await worker(await submit());
    expect((await studio.read(id)).choices).toHaveLength(0);
    const job = await submit();
    await revoke();
    await worker(job);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(await credits()).toEqual({
      available: 100,
      reserved: 0,
      captured: 0,
    });
  });

  it("rolls back publication and capture together, then expires without a second dispatch", async () => {
    const generate = vi.fn(fixture.generate);
    const { studio, draft, credits, worker } = await tenant({ generate });
    const { id, version } = await draft();
    const job = await studio.submit(
      id,
      version,
      await studio.quote(id, version),
      randomUUID(),
      true,
    );
    expect(await studio.status(job)).toBe("queued");
    const other = await tenant();
    await expect(other.studio.status(job)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(other.studio.cancel(job)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await client`alter table outbound_billing_obligations add constraint fail_capture check (state <> 'captured') not valid`;
    try {
      await expect(worker(job)).rejects.toThrow();
      expect(await studio.status(job)).toBe("running");
      expect((await studio.read(id)).choices).toEqual([]);
      expect(await credits()).toEqual({
        available: 98,
        reserved: 2,
        captured: 0,
      });
    } finally {
      await client`alter table outbound_billing_obligations drop constraint fail_capture`;
    }
    await client`update outbound_jobs set lease_until=now()-interval '1 second' where id=${job}`;
    await worker(job);
    expect(await studio.status(job)).toBe("cancelled");
    expect(await credits()).toEqual({
      available: 100,
      reserved: 0,
      captured: 0,
    });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("walks the Studio from review through explicit spend, warning acknowledgement, manual copy, and a scope change", async () => {
    const { studio, worker, credits } = await tenant({
      review: ({ message }) => ({
        conflicts: [],
        mappings: [],
        findings: message
          ? [
              {
                id: "voice",
                code: "tone",
                severity: "advisory",
                message: "Check your tone.",
              },
            ]
          : [],
      }),
    });
    const submit = vi.spyOn(studio, "submit");
    const ui = (scopeKey: string) =>
      createElement(OutboundStudio, { scopeKey, actions: studio });
    const { rerender } = render(ui("one"));
    try {
      const click = async (name: string | RegExp) => {
        const button = await screen.findByRole("button", { name });
        await waitFor(() => expect(button.matches(":disabled")).toBe(false));
        fireEvent.click(button);
      };
      for (const [name, value] of Object.entries({
        Sender: brief.sender,
        Offer: brief.offer,
        "Call to action": brief.cta,
        Recipient: prospect.name,
        Company: prospect.company,
      })) {
        fireEvent.change(screen.getByLabelText(name), { target: { value } });
      }
      await click("Review context");
      await click("Confirm context");
      await click("Get generation quote");
      expect(submit).not.toHaveBeenCalled();
      await click("Generate for 2 test credits");
      await screen.findByText("Generation queued");
      expect(submit).toHaveBeenCalledTimes(1);
      await worker(await submit.mock.results[0].value);
      await click("Check progress");
      await click(/Use .*release 1/);
      await click("Validate message");
      await screen.findByText("Check your tone.");
      expect(screen.getByText("Prepare manual copy").matches(":disabled")).toBe(
        true,
      );
      await click("Acknowledge warnings and accept");
      await click("Prepare manual copy");
      const preview = await screen.findByLabelText(
        "Accepted text for manual copy",
      );
      expect(preview).toMatchObject({
        value: "Compare notes about release 1?",
        readOnly: true,
      });
      expect(await credits()).toMatchObject({ captured: 2, reserved: 0 });
      fireEvent.change(screen.getByLabelText("Connection note"), {
        target: { value: "Changed text" },
      });
      expect(
        screen.queryByLabelText("Accepted text for manual copy"),
      ).toBeNull();
      expect(screen.getByText("Prepare manual copy").matches(":disabled")).toBe(
        true,
      );
      rerender(ui("two"));
      expect(screen.queryByText("Prepare manual copy")).toBeNull();
      expect(screen.getByLabelText("Recipient")).toMatchObject({ value: "" });
    } finally {
      cleanup();
    }
  });

  it("allows only the owner to erase private content and fences late results while preserving ledger evidence", async () => {
    const started = Promise.withResolvers<void>();
    const deliver = Promise.withResolvers<void>();
    const { studio, ownerStudio, worker, draft, credits } = await tenant({
      generate: async (input) => {
        started.resolve();
        await deliver.promise;
        return fixture.generate(input);
      },
    });
    const { id, prospectId, version } = await draft();
    const edited = await studio.edit(
      id,
      version,
      "note",
      "This will be deleted.",
    );
    const v = edited.draft.version;
    await studio.validate(id, v, "note");
    const quote = await studio.quote(id, v);
    const key = randomUUID();
    const job = await studio.submit(id, v, quote, key, true);
    const running = worker(job);
    await Promise.race([started.promise, running]);
    try {
      await expect(studio.deleteProspect(prospectId, 1)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(ownerStudio.deleteProspect(prospectId, 2)).rejects.toThrow();
      await ownerStudio.deleteProspect(prospectId, 1);
      await expect(studio.read(id)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    } finally {
      deliver.resolve();
      await running;
    }
    expect(await studio.submit(id, v, quote, key, true)).toBe(job);
    expect(await studio.status(job)).toBe("cancelled");
    expect(await credits()).toEqual({
      available: 100,
      reserved: 0,
      captured: 0,
    });
    expect(
      await client`select id from outbound_prospect_revisions where prospect_id=${prospectId}`,
    ).toHaveLength(0);
    expect(
      await client`select id from outbound_message_revisions where draft_id=${id}`,
    ).toHaveLength(0);
    expect(
      await client`select disposition from outbound_billing_obligations where job_id=${job}`,
    ).toMatchObject([{ disposition: "discard_deleted" }]);
  });

  it("holds two active generation slots per workspace and admits new work after cancellation", async () => {
    const generate = vi.fn(fixture.generate);
    const { studio, worker, draft, credits } = await tenant({ generate });
    const { id, version } = await draft();
    const submit = async () =>
      studio.submit(
        id,
        version,
        await studio.quote(id, version),
        randomUUID(),
        true,
      );
    const first = await submit(),
      second = await submit();
    await expect(submit()).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(await credits()).toMatchObject({ reserved: 4, captured: 0 });
    await studio.cancel(first);
    await studio.cancel(first);
    await worker(first);
    expect(generate).not.toHaveBeenCalled();
    const third = await submit();
    await studio.cancel(second);
    await studio.cancel(third);
    expect(await credits()).toEqual({
      available: 100,
      reserved: 0,
      captured: 0,
    });
  });

  it("shares the review limit across context and claim checks, while allowing an exact cache hit", async () => {
    const review = vi.fn(fixture.review);
    const { studio, draft } = await tenant({ review });
    const { id, version } = await draft();
    const { draft: edited } = await studio.edit(
      id,
      version,
      "note",
      "Compare notes?",
    );
    const check = await studio.validate(id, edited.version, "note");
    for (let count = 2; count < 10; count++)
      await studio.prepare(brief, prospect);
    await expect(studio.prepare(brief, prospect)).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
    expect(await studio.validate(id, edited.version, "note")).toEqual(check);
    expect(review).toHaveBeenCalledTimes(10);
  });
});
