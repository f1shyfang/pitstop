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
  generate: async ({ mode, selective }) => ({
    conflicts: [],
    candidates: (selective
      ? [selective.slot]
      : mode === "connection_request"
        ? ["note", "note", "note"]
        : ["initial", "follow_up_1", "follow_up_2"]
    ).map((slot, i) => ({
      slot,
      text: selective
        ? "A different opening?"
        : `Compare notes about release ${i + 1}?`,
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

  it("rejects another reservation for the same member and price during settlement", async () => {
    const { studio, draft, credits, worker } = await tenant();
    const { id, version } = await draft();
    const submit = async () =>
      studio.submit(
        id,
        version,
        await studio.quote(id, version),
        randomUUID(),
        true,
      );
    const first = await submit();
    const second = await submit();
    await client`update outbound_billing_obligations a
      set reservation_id=b.reservation_id, quote_id=b.quote_id
      from outbound_billing_obligations b
      where a.job_id=${first} and b.job_id=${second}`;
    await expect(studio.cancel(first)).rejects.toThrow();
    await expect(worker(first)).rejects.toThrow();
    expect((await studio.read(id)).choices).toEqual([]);
    expect(await credits()).toEqual({
      available: 96,
      reserved: 4,
      captured: 0,
    });
    await studio.cancel(second);
    expect(await credits()).toEqual({
      available: 98,
      reserved: 2,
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

  const click = async (name: string | RegExp) => {
    const button = await screen.findByRole("button", { name });
    await waitFor(() => expect(button.matches(":disabled")).toBe(false));
    fireEvent.click(button);
    // Native database actions can outlive Testing Library's one-second
    // lookup window on a loaded CI host. Wait for the actual UI transition.
    await waitFor(
      () => expect(document.querySelector('[aria-busy="true"]')).toBeNull(),
      { timeout: 5000 },
    );
  };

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
    const firstLoad = render(ui("one"));
    try {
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
      firstLoad.unmount();
      const { rerender } = render(ui("one"));
      await click("Saved drafts");
      await click(/Open Riley/);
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

  it.each(["connection_request", "existing_connection"] as const)(
    "binds the quote to a single replacement and preserves accepted text for %s",
    async (mode) => {
      const generate = vi.fn(fixture.generate);
      const { studio, worker, draft, credits } = await tenant({ generate });
      const { id, version } = await draft(mode);
      const target = mode === "connection_request" ? "note" : "follow_up_1";
      await expect(studio.quote(id, version, target)).rejects.toThrow();
      await worker(
        await studio.submit(
          id,
          version,
          await studio.quote(id, version),
          randomUUID(),
          true,
        ),
      );
      let view = await studio.read(id);
      const ordered =
        mode === "connection_request"
          ? (["note"] as const)
          : (["initial", "follow_up_1", "follow_up_2"] as const);
      for (const slot of ordered) {
        view = await studio.edit(
          id,
          view.draft.version,
          slot,
          `Reviewed ${slot}`,
        );
        const check = await studio.validate(id, view.draft.version, slot);
        view = await studio.accept(id, view.draft.version, slot, check.id, []);
      }
      const old = view.draft.version;
      const before = await studio.export(id, old);
      const quote = await studio.quote(id, old, target);
      const key = randomUUID();
      await expect(studio.submit(id, old, quote, key, true)).rejects.toThrow();
      const job = await studio.submit(id, old, quote, key, true, target);
      await expect(studio.submit(id, old, quote, key, true)).rejects.toThrow();
      expect((await studio.resume(id)).job).toEqual({
        id: job,
        state: "queued",
      });
      await worker(job);
      expect(generate.mock.calls.at(-1)?.[0].selective).toEqual({
        slot: target,
        current: `Reviewed ${target}`,
        preceding: mode === "connection_request" ? [] : ["Reviewed initial"],
      });
      const refreshed = await studio.resume(id);
      expect(refreshed.job).toEqual({ id: job, state: "succeeded" });
      expect(refreshed.view.choices).toHaveLength(view.choices.length + 1);
      expect(refreshed.view.draft.acceptances).toEqual(view.draft.acceptances);
      expect(await studio.export(id, refreshed.view.draft.version)).toBe(
        before,
      );
      expect(await credits()).toEqual({
        available: 96,
        reserved: 0,
        captured: 4,
      });
      const replacement = refreshed.view.choices.find(
        (c) => c.text === "A different opening?",
      );
      if (!replacement) throw new Error("Missing replacement");
      expect(replacement.slot).toBe(target);
      const selected = await studio.select(
        id,
        refreshed.view.draft.version,
        replacement.id,
      );
      expect(selected.draft.acceptances[target]).toBeUndefined();
      if (mode === "existing_connection") {
        expect(selected.draft.acceptances.initial).toEqual(
          view.draft.acceptances.initial,
        );
        expect(selected.draft.acceptances.follow_up_2).toBeUndefined();
        expect(selected.draft.selected.follow_up_2).toEqual(
          view.draft.selected.follow_up_2,
        );
      }
      await expect(studio.export(id, selected.draft.version)).rejects.toThrow();
    },
  );

  it("rejects a full set returned for one replacement and releases the hold", async () => {
    const { studio, draft, worker, credits } = await tenant({
      generate: (input) => fixture.generate({ ...input, selective: undefined }),
    });
    const { id, version } = await draft();
    const { draft: edited } = await studio.edit(
      id,
      version,
      "note",
      "Keep this",
    );
    const v = edited.version;
    const job = await studio.submit(
      id,
      v,
      await studio.quote(id, v, "note"),
      randomUUID(),
      true,
      "note",
    );
    await worker(job);
    expect(await studio.status(job)).toBe("failed");
    expect((await studio.read(id)).choices).toHaveLength(1);
    expect(await credits()).toEqual({
      available: 100,
      reserved: 0,
      captured: 0,
    });
  });

  it("adopts a reviewed revision explicitly, invalidates old checks and preserves the original generation context", async () => {
    const started = Promise.withResolvers<void>();
    const deliver = Promise.withResolvers<void>();
    const { studio, draft, worker, credits } = await tenant({
      generate: async (input) => {
        if (input.selective) {
          started.resolve();
          await deliver.promise;
        }
        return fixture.generate(input);
      },
    });
    const other = await tenant();
    const { id, version } = await draft();
    await worker(
      await studio.submit(
        id,
        version,
        await studio.quote(id, version),
        randomUUID(),
        true,
      ),
    );
    const initial = await studio.read(id);
    const revision = initial.choices[0].id;
    const { draft: choice } = await studio.select(
      id,
      initial.draft.version,
      revision,
    );
    const check = await studio.validate(id, choice.version, "note");
    const { draft: accepted } = await studio.accept(
      id,
      choice.version,
      "note",
      check.id,
      [],
    );
    const v = accepted.version;
    const fresh = await studio.revise(
      id,
      v,
      { ...brief, offer: "A revised offer" },
      { ...prospect, company: "Another company" },
    );
    expect(fresh.parentContextId).toBe(initial.context.id);
    expect(fresh.prospectId).toBe(initial.context.prospectId);
    expect(fresh.prospectRevisionId).not.toBe(
      initial.context.prospectRevisionId,
    );
    expect(await studio.export(id, v)).toBe(initial.choices[0].text);
    await expect(studio.adopt(id, v, fresh.id, 2)).rejects.toThrow();
    await expect(other.studio.adopt(id, v, fresh.id, 1)).rejects.toThrow();
    const job = await studio.submit(
      id,
      v,
      await studio.quote(id, v, "note"),
      randomUUID(),
      true,
      "note",
    );
    const running = worker(job);
    await Promise.race([running, started.promise]);
    try {
      const updated = await studio.adopt(id, v, fresh.id, 1);
      expect(updated.draft.contextEpoch).toBe(accepted.contextEpoch + 1);
      expect(updated.draft.selected).toEqual(accepted.selected);
      expect(updated.draft.acceptances).toEqual({});
      expect(updated.checks).toEqual({});
      expect(updated.context.briefSnapshot.offer).toBe("A revised offer");
      await expect(studio.export(id, updated.draft.version)).rejects.toThrow();
      await expect(
        studio.accept(id, updated.draft.version, "note", check.id, []),
      ).rejects.toThrow();
      expect((await studio.source(id, revision)).briefSnapshot).toEqual(brief);
      await expect(other.studio.source(id, revision)).rejects.toThrow();
    } finally {
      deliver.resolve();
      await running;
    }
    expect(await studio.status(job)).toBe("cancelled");
    expect(await credits()).toMatchObject({ captured: 2, reserved: 0 });
    expect((await studio.read(id)).choices).toHaveLength(3);
  });

  it.each(["validation", "generation"] as const)(
    "blocks a late conflict from %s until explicit review and resolution",
    async (kind) => {
      const facts = ["Sydney", "Tokyo"].map((text, i) => ({
        id: randomUUID(),
        subject: "recipient",
        attribute: `city_${i}`,
        text,
        classification: "confirmed" as const,
      }));
      const conflicts = [
        {
          id: "city",
          reason: "Which office?",
          factIds: facts.map((f) => f.id),
        },
      ];
      const { studio, worker, credits } = await tenant({
        generate: async () => ({ conflicts, candidates: [] }),
        review: ({ message }) => ({
          conflicts: message ? conflicts : [],
          findings: [],
          mappings: [],
        }),
      });
      const initial = await studio.prepare(brief, { ...prospect, facts });
      const {
        draft: { id, version },
      } = await studio.confirm(initial.id, 1, "connection_request");
      const {
        draft: { version: v },
      } = await studio.edit(id, version, "note", "Meet in Sydney?");
      if (kind === "validation") {
        expect((await studio.validate(id, v, "note")).status).toBe("block");
      } else {
        const job = await studio.submit(
          id,
          v,
          await studio.quote(id, v),
          randomUUID(),
          true,
        );
        await worker(job);
        expect(await studio.status(job)).toBe("blocked");
      }
      const { context } = await studio.read(id);
      expect(context.status).toBe("blocked");
      await expect(studio.quote(id, v)).rejects.toThrow();
      await expect(studio.validate(id, v, "note")).rejects.toThrow();
      await expect(studio.resolve(context.id, 1, [])).rejects.toThrow();
      const resolved = await studio.resolve(context.id, 1, [
        {
          conflictId: context.conflicts[0].id,
          choice: "select",
          selectedFactId: facts[0].id,
        },
      ]);
      expect(resolved.status).toBe("clear");
      expect(
        resolved.facts.find((f) => f.id === facts[1].id)?.classification,
      ).toBe("excluded");
      const updated = await studio.adopt(id, v, resolved.id, 1);
      expect(updated.context.resolutions).toHaveLength(1);
      expect(updated.draft.selected.note?.text).toBe("Meet in Sydney?");
      expect(await credits()).toEqual({
        available: 100,
        reserved: 0,
        captured: 0,
      });
    },
  );
  it("opens a saved draft, regenerates one alternative, adopts a new context, and hides the editor after losing access", async () => {
    const { studio, draft, worker, revoke } = await tenant();
    const { id, version } = await draft();
    const { draft: edited } = await studio.edit(
      id,
      version,
      "note",
      "Original accepted text.",
    );
    const check = await studio.validate(id, edited.version, "note");
    await studio.accept(id, edited.version, "note", check.id, []);
    const other = await tenant();
    expect((await other.studio.saved()).items).toHaveLength(0);
    await expect(other.studio.resume(id)).rejects.toThrow();
    const submit = vi.spyOn(studio, "submit");
    render(
      createElement(OutboundStudio, { scopeKey: "revision", actions: studio }),
    );
    try {
      await click("Saved drafts");
      await click(/Open Riley/);
      await click("Quote one alternative for Connection note");
      await screen.findByText(/One alternative for Connection note/);
      await click("Generate for 2 test credits");
      await screen.findByText("Generation queued");
      expect(submit.mock.calls[0][5]).toBe("note");
      await worker(await submit.mock.results[0].value);
      await click("Check progress");
      await screen.findByRole("button", { name: /Use .*different opening/ });
      await click("Prepare manual copy");
      expect(
        await screen.findByLabelText("Accepted text for manual copy"),
      ).toMatchObject({ value: "Original accepted text." });
      await click("Revise context");
      expect(screen.getByLabelText("Offer")).toMatchObject({
        value: brief.offer,
      });
      fireEvent.change(screen.getByLabelText("Offer"), {
        target: { value: "A revised offer" },
      });
      await click("Review context");
      await screen.findByText(/A revised offer/);
      await click("Adopt context and reset acceptance");
      expect(await screen.findByLabelText("Connection note")).toMatchObject({
        value: "Original accepted text.",
      });
      expect(screen.getByText("Prepare manual copy").matches(":disabled")).toBe(
        true,
      );
      await click("Start separate existing connection draft");
      await screen.findByLabelText("Opening message");
      const { items } = await studio.saved();
      expect(items).toHaveLength(2);
      expect((await studio.read(items[0].id)).context.briefSnapshot.offer).toBe(
        "A revised offer",
      );
      expect((await studio.read(id)).draft.selected.note?.text).toBe(
        "Original accepted text.",
      );
      await revoke();
      await click("Reload draft");
      await screen.findByText(/Access to this draft/);
      expect(screen.queryByLabelText("Opening message")).toBeNull();
    } finally {
      cleanup();
    }
  });

  it("restores normalized over-limit text and blocked reviews without auto-validation on resume", async () => {
    const review = vi.fn(fixture.review);
    const { studio, draft } = await tenant({ review });
    const { id, version } = await draft();
    const body = `  Keep exact spacing.\r\n${"🌱".repeat(201)}`;
    const { draft: long } = await studio.edit(id, version, "note", body);
    expect((await studio.resume(id)).view.draft.selected.note?.text).toBe(
      body.replace("\r\n", "\n"),
    );
    await expect(studio.validate(id, long.version, "note")).rejects.toThrow();
    const { draft: short } = await studio.edit(
      id,
      long.version,
      "note",
      "Guaranteed sales",
    );
    const blocked = await studio.validate(id, short.version, "note");
    expect(blocked.status).toBe("block");
    const { view } = await studio.resume(id);
    expect(view.checks.note).toEqual(blocked);
    await expect(studio.export(id, short.version)).rejects.toThrow();
    expect(review).toHaveBeenCalledTimes(2);
  });
  it("requires explicit conflict resolution in Studio and rejects a proposal predating a late contradiction", async () => {
    const facts = ["Sydney", "Tokyo"].map((text, i) => ({
      id: randomUUID(),
      subject: "recipient",
      attribute: `office_${i}`,
      text,
      sourceLabel: "Manual notes",
      classification: "confirmed" as const,
    }));
    const { studio, worker } = await tenant({
      generate: async () => ({
        conflicts: [
          {
            id: "office",
            reason: "Which office?",
            factIds: facts.map((f) => f.id),
          },
        ],
        candidates: [],
      }),
    });
    const original = await studio.prepare(brief, { ...prospect, facts });
    const {
      draft: { id, version },
    } = await studio.confirm(original.id, 1, "connection_request");
    const earlier = await studio.revise(id, version, brief, prospect);
    await worker(
      await studio.submit(
        id,
        version,
        await studio.quote(id, version),
        randomUUID(),
        true,
      ),
    );
    await expect(studio.adopt(id, version, earlier.id, 1)).rejects.toThrow();
    await expect(
      studio.confirm(earlier.id, 1, "existing_connection"),
    ).rejects.toThrow();
    render(
      createElement(OutboundStudio, { scopeKey: "conflicts", actions: studio }),
    );
    try {
      await click("Saved drafts");
      await click(/Open Riley/);
      expect(
        screen.getByText("Get generation quote").matches(":disabled"),
      ).toBe(true);
      await click("Revise context");
      expect(screen.getByText("Which office?")).toBeTruthy();
      fireEvent.click(
        screen.getByRole("radio", { name: /Confirm Sydney Manual notes/ }),
      );
      await click("Review resolved context");
      await click("Adopt context and reset acceptance");
      const { context } = await studio.read(id);
      expect(context.status).toBe("clear");
      expect(
        context.facts.find((f) => f.text === "Tokyo")?.classification,
      ).toBe("excluded");
      expect(
        context.facts.find((f) => f.text === "Sydney")?.classification,
      ).toBe("confirmed");
    } finally {
      cleanup();
    }
  });
});
