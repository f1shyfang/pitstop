import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";

const url = process.env.SCHEMA_PARITY_MODEL_DATABASE_URL;
if (process.env.SCHEMA_PARITY_NATIVE_REQUIRED === "true" && !url)
  throw new Error("explicit allocated model database required");

describe.skipIf(!url)("native deferred Publishing tenant credential FK", () => {
  let fixture: ResearchFixture;
  let workspaceId: string;
  let otherWorkspaceId: string;
  beforeAll(async () => {
    if (!url) throw new Error("explicit allocated model database required");
    const journal = JSON.parse(
      readFileSync(
        new URL("../../../drizzle/meta/_journal.json", import.meta.url),
        "utf8",
      ),
    );
    fixture = await openResearchFixture(url, journal.entries.length);
    workspaceId = (await fixture.ownerFixture()).workspaceId;
    otherWorkspaceId = (await fixture.ownerFixture()).workspaceId;
  }, 120_000);
  afterAll(async () => {
    if (fixture) await fixture.close();
  });

  async function account(
    tx: postgres.TransactionSql,
    id: string,
    credentialId: string,
  ) {
    await tx`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,credential_id)
      VALUES(${id},${workspaceId},'youtube',${id},'Deferred FK fixture',${credentialId})`;
  }
  async function credential(
    tx: postgres.TransactionSql,
    id: string,
    tenant = workspaceId,
  ) {
    await tx`INSERT INTO publishing_credential_vault(id,workspace_id,provider,purpose,subject_ref,key_id,sealed_payload)
      VALUES(${id},${tenant},'youtube','publishing',${id},'synthetic-fk-fixture',${Buffer.alloc(29)})`;
  }
  async function assertAbsent(accountId: string) {
    const [row] =
      await fixture.client`SELECT count(*)::int AS count FROM publishing_accounts WHERE id=${accountId}`;
    expect(row.count).toBe(0);
  }

  it("permits account-before-vault insertion and validates the repaired tuple at commit", async () => {
    const accountId = randomUUID(),
      credentialId = randomUUID();
    await fixture.client.begin(async (tx) => {
      await account(tx, accountId, credentialId);
      const [pending] =
        await tx`SELECT count(*)::int AS count FROM publishing_accounts WHERE id=${accountId}`;
      expect(pending.count).toBe(1);
      await credential(tx, credentialId);
    });
    const [stored] =
      await fixture.client`SELECT credential_id FROM publishing_accounts WHERE id=${accountId}`;
    expect(stored.credential_id).toBe(credentialId);
  });

  it("rejects an unrepaired tuple at COMMIT and rolls back the account", async () => {
    const accountId = randomUUID(),
      credentialId = randomUUID();
    let inserted = false;
    await expect(
      fixture.client.begin(async (tx) => {
        await account(tx, accountId, credentialId);
        inserted = true;
      }),
    ).rejects.toMatchObject({
      code: "23503",
      constraint_name: "publishing_accounts_credential_fk",
    });
    expect(inserted).toBe(true);
    await assertAbsent(accountId);
    await fixture.client.begin(async (tx) => {
      await account(tx, accountId, credentialId);
      await credential(tx, credentialId);
    });
  });

  it("detects a foreign workspace credential on immediate validation and permits exact repair", async () => {
    const accountId = randomUUID(),
      foreign = randomUUID(),
      local = randomUUID();
    await fixture.client.begin(async (tx) => {
      await credential(tx, foreign, otherWorkspaceId);
      await account(tx, accountId, foreign);
      await expect(
        tx.savepoint(async (savepoint) => {
          await savepoint`SET CONSTRAINTS publishing_accounts_credential_fk IMMEDIATE`;
        }),
      ).rejects.toMatchObject({
        code: "23503",
        constraint_name: "publishing_accounts_credential_fk",
      });
      await credential(tx, local);
      await tx`UPDATE publishing_accounts SET credential_id=${local},revision=revision+1 WHERE id=${accountId}`;
    });
    const [stored] =
      await fixture.client`SELECT credential_id,revision FROM publishing_accounts WHERE id=${accountId}`;
    expect(stored.credential_id).toBe(local);
    expect(Number(stored.revision)).toBe(2);
  });

  it("rejects the foreign workspace tuple at COMMIT without deleting its credential", async () => {
    const accountId = randomUUID(),
      foreign = randomUUID();
    await fixture.client.begin((tx) =>
      credential(tx, foreign, otherWorkspaceId),
    );
    await expect(
      fixture.client.begin((tx) => account(tx, accountId, foreign)),
    ).rejects.toMatchObject({
      code: "23503",
      constraint_name: "publishing_accounts_credential_fk",
    });
    await assertAbsent(accountId);
    const [stored] =
      await fixture.client`SELECT workspace_id FROM publishing_credential_vault WHERE id=${foreign}`;
    expect(stored.workspace_id).toBe(otherWorkspaceId);
  });
});
