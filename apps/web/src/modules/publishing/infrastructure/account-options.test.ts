import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import { applyPublishingConnectionComponentColumns } from "@/modules/publishing/infrastructure/component-connection-columns.test-fixture";
import { listPlanningOrganicAccountsInTransaction } from "../composition";
import * as schema from "./schema";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const outsiderWorkspaceId = "00000000-0000-4000-8000-000000000099";
const actorId = "00000000-0000-4000-8000-000000000002";
const outsiderId = "00000000-0000-4000-8000-000000000003";
const accountId = "10000000-0000-4000-8000-000000000001";
const disabledAccountId = "10000000-0000-4000-8000-000000000002";
const credentialId = "20000000-0000-4000-8000-000000000001";
const migrationPath = fileURLToPath(
  new URL("../../../../drizzle/0007_publishing.sql", import.meta.url),
);
const providerEnvNames = [
  "APP_ORIGIN",
  "TIKTOK_CLIENT_KEY",
  "TIKTOK_CLIENT_SECRET",
  "PUBLISHING_KEYRING_ACTIVE_ID",
  "PUBLISHING_KEYRING_KEYS",
] as const;
const previousProviderEnv = new Map(
  providerEnvNames.map((name) => [name, process.env[name]]),
);
let engine: PGlite | undefined;

afterEach(async () => {
  await engine?.close();
  engine = undefined;
  for (const name of providerEnvNames) {
    const value = previousProviderEnv.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

async function createTestDatabase() {
  engine = new PGlite();
  await engine.exec(`
    CREATE TABLE users(id uuid PRIMARY KEY, clerk_user_id text UNIQUE);
    CREATE TABLE identity_workspaces(id uuid PRIMARY KEY, owner_user_id uuid NOT NULL);
    CREATE TABLE identity_memberships(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, user_id uuid NOT NULL, UNIQUE(workspace_id,user_id));
    CREATE TABLE identity_audit_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, actor_user_id uuid, actor_kind text NOT NULL, action text NOT NULL, target_type text NOT NULL, target_id text NOT NULL, metadata jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO users VALUES ('${actorId}','actor-local');
    INSERT INTO users VALUES ('${outsiderId}','outsider-local');
    INSERT INTO identity_workspaces VALUES ('${workspaceId}','${actorId}');
    INSERT INTO identity_memberships(workspace_id,user_id) VALUES ('${workspaceId}','${actorId}');
    INSERT INTO identity_workspaces VALUES ('${outsiderWorkspaceId}','${outsiderId}');
    INSERT INTO identity_memberships(workspace_id,user_id) VALUES ('${outsiderWorkspaceId}','${outsiderId}');
  `);
  await engine.exec(await readFile(migrationPath, "utf8"));
  await applyPublishingConnectionComponentColumns(engine);
  const db = drizzle(engine, { schema });
  const actor = { userId: actorId } as Actor;
  return { db, actor };
}

describe("Publishing-owned Planning organic account options", () => {
  it("returns safe, workspace-scoped account choices and stable source versions", async () => {
    const { db, actor } = await createTestDatabase();
    const syntheticKey = Buffer.alloc(32, 17).toString("base64");
    process.env.APP_ORIGIN = "https://local.invalid";
    process.env.TIKTOK_CLIENT_KEY = "synthetic-client-key";
    process.env.TIKTOK_CLIENT_SECRET = "synthetic-client-secret";
    process.env.PUBLISHING_KEYRING_ACTIVE_ID = "local-key-v1";
    process.env.PUBLISHING_KEYRING_KEYS = JSON.stringify({
      "local-key-v1": syntheticKey,
    });
    await engine!.exec(`
      INSERT INTO publishing_credential_vault(
        id,workspace_id,provider,purpose,subject_ref,key_id,sealed_payload,expires_at,revision
      ) VALUES (
        '${credentialId}','${workspaceId}','tiktok','publishing','${accountId}',
        'local-key-v1',decode(repeat('ab',29),'hex'),'2040-01-01T00:00:00Z',1
      );
      INSERT INTO publishing_accounts(
        id,workspace_id,provider,provider_subject,display_name,handle,status,
        granted_scopes,mode_capabilities,credential_id,updated_at
      ) VALUES (
        '${accountId}','${workspaceId}','tiktok','provider-subject-1','Studio','@studio','connected',
        ARRAY['video.publish'],jsonb_build_object('tiktok_direct',true),'${credentialId}',
        '2026-10-29T00:00:00.000001Z'
      ),(
        '${disabledAccountId}','${workspaceId}','tiktok','provider-subject-2','Disabled','@disabled','disabled',
        ARRAY[]::text[],jsonb_build_object(),'${credentialId}',
        '2026-10-29T00:00:00.000002Z'
      );
    `);

    const list = () =>
      db.transaction((tx) =>
        listPlanningOrganicAccountsInTransaction(
          tx as unknown as AppTx,
          actor,
          workspaceId,
        ),
      );
    const first = await list();
    expect(first).toMatchObject({
      available: true,
      items: [
        {
          id: disabledAccountId,
          label: "Disabled",
          connected: false,
          usable: false,
        },
        {
          id: accountId,
          label: "Studio",
          connected: true,
          usable: true,
        },
      ],
    });
    const studio = first.items.find((item) => item.id === accountId)!;
    expect(studio.version).toMatch(/^[0-9a-f]{64}$/u);
    expect(Object.keys(studio).sort()).toEqual([
      "connected",
      "id",
      "label",
      "usable",
      "version",
    ]);
    expect(JSON.stringify(first)).not.toMatch(
      /credential|token|secret|payload/iu,
    );

    const clientSecret = process.env.TIKTOK_CLIENT_SECRET;
    delete process.env.TIKTOK_CLIENT_SECRET;
    const providerUnconfigured = await list();
    const unconfiguredStudio = providerUnconfigured.items.find(
      (item) => item.id === accountId,
    )!;
    expect(unconfiguredStudio.usable).toBe(false);
    expect(unconfiguredStudio.version).not.toBe(studio.version);
    process.env.TIKTOK_CLIENT_SECRET = clientSecret;

    await engine!.exec(
      `UPDATE publishing_credential_vault SET sealed_payload=decode(repeat('cd',29),'hex') WHERE id='${credentialId}'`,
    );
    const unchangedSecret = await list();
    expect(
      unchangedSecret.items.find((item) => item.id === accountId)?.version,
    ).toBe(studio.version);

    await engine!.exec(
      `UPDATE publishing_credential_vault SET revision=revision+1 WHERE id='${credentialId}'`,
    );
    const revisedCredential = await list();
    const revisedStudio = revisedCredential.items.find(
      (item) => item.id === accountId,
    )!;
    expect(revisedStudio.version).not.toBe(studio.version);
    expect(revisedStudio.usable).toBe(true);

    await engine!.exec(
      `UPDATE publishing_credential_vault SET revoked_at=now() WHERE id='${credentialId}'`,
    );
    const revokedCredential = await list();
    const revokedStudio = revokedCredential.items.find(
      (item) => item.id === accountId,
    )!;
    expect(revokedStudio.version).not.toBe(revisedStudio.version);
    expect(revokedStudio.usable).toBe(false);

    await expect(
      db.transaction((tx) =>
        listPlanningOrganicAccountsInTransaction(
          tx as unknown as AppTx,
          { userId: outsiderId } as Actor,
          workspaceId,
        ),
      ),
    ).rejects.toThrow();
  });
});
