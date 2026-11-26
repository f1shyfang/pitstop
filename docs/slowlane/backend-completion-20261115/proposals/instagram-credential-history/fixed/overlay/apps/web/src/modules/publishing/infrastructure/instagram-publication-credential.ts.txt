import "server-only";
import { sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { KeyringPort, PublishingOwnerContext } from "../application/ports";
import { instagramPublicationPrerequisite } from "./instagram-credential-codec";
import { createDurableCredentialVault } from "./secrets";

export type InstagramPublicationCredentialBinding = Readonly<{
  protocol: "instagram_facebook_login_v1";
  accountId: string;
  accountRevision: string;
  credentialId: string;
  credentialRevision: string;
  credentialFingerprint: string;
  professionalAccountId: string;
  facebookUserId: string;
  pageId: string;
  pageTasks: readonly string[];
  grantedScopes: readonly string[];
  appId: string;
  graphVersion: string;
  observedAt: string;
  userExpiresAt: string;
}>;
type Selector = Readonly<{
  accountId: string;
  expectedAccountRevision?: string;
  expectedCredentialRevision?: string;
  expectedCredentialFingerprint?: string;
}>;

/** Owner metadata only. No User token callback can be authorized before the
 * genuine V3 review/operation factory exists. Supplied AppTx/budgets are retained. */
export function createInstagramPublicationCredential(input: {
  keyring: KeyringPort;
}) {
  const vault = createDurableCredentialVault(input.keyring);
  async function snapshot(tx: AppTx, workspaceId: string, selector: Selector) {
    const [r] =
      await tx.execute(sql`SELECT a.id,a.revision::text AS account_revision,a.provider_subject,a.granted_scopes,a.credential_id,
      v.revision::text AS credential_revision,encode(digest(v.sealed_payload,'sha256'),'hex') AS credential_fingerprint,
      clock_timestamp()::text AS now
      FROM publishing_accounts a JOIN publishing_credential_vault v ON v.workspace_id=a.workspace_id AND v.id=a.credential_id
      WHERE a.workspace_id=${workspaceId}::uuid AND a.id=${selector.accountId}::uuid AND a.provider='instagram' AND a.status='connected'
      AND v.provider='instagram' AND v.purpose='publishing' AND v.subject_ref=a.id::text AND v.revoked_at IS NULL
      AND v.expires_at>clock_timestamp() FOR SHARE OF a,v`);
    if (
      !r ||
      (selector.expectedAccountRevision &&
        r.account_revision !== selector.expectedAccountRevision) ||
      (selector.expectedCredentialRevision &&
        r.credential_revision !== selector.expectedCredentialRevision) ||
      (selector.expectedCredentialFingerprint &&
        r.credential_fingerprint !== selector.expectedCredentialFingerprint)
    )
      return null;
    return r;
  }
  async function read(
    tx: AppTx,
    workspaceId: string,
    selector: Selector,
    actor: { actorUserId: string | null; actorKind: "user" | "system" },
  ) {
    const first = await snapshot(tx, workspaceId, selector);
    if (!first) return null;
    const loaded = await vault.load(
      tx,
      {
        workspaceId,
        provider: "instagram",
        purpose: "publishing",
        subjectRef: selector.accountId,
      },
      String(first.credential_id),
      actor,
    );
    if (!loaded) return null;
    const current = await snapshot(tx, workspaceId, {
      ...selector,
      expectedAccountRevision: String(first.account_revision),
      expectedCredentialRevision: String(first.credential_revision),
      expectedCredentialFingerprint: String(first.credential_fingerprint),
    });
    if (!current || loaded.revision !== Number(current.credential_revision))
      return null;
    const result = instagramPublicationPrerequisite(loaded.payload, {
      professionalAccountId: String(current.provider_subject),
      appId: process.env.META_APP_ID ?? "",
      graphVersion: process.env.META_GRAPH_VERSION ?? "",
      now: new Date(String(current.now)),
    });
    if (result.state !== "retained_credential") return null;
    if (
      JSON.stringify([...loaded.payload.scopes].sort()) !==
      JSON.stringify([...(current.granted_scopes as string[])].sort())
    )
      return null;
    const f = result.facebookLogin;
    const binding = Object.freeze({
      protocol: f.protocol,
      accountId: selector.accountId,
      accountRevision: String(current.account_revision),
      credentialId: String(current.credential_id),
      credentialRevision: String(current.credential_revision),
      credentialFingerprint: String(current.credential_fingerprint),
      professionalAccountId: f.professionalAccountId,
      facebookUserId: f.facebookUserId,
      pageId: f.pageId,
      pageTasks: Object.freeze([...f.pageTasks]),
      grantedScopes: Object.freeze([...loaded.payload.scopes]),
      appId: f.appId,
      graphVersion: f.graphVersion,
      observedAt: f.observedAt,
      userExpiresAt: f.userExpiresAt!,
    });
    return binding;
  }
  return {
    async inspectRetainedForOwner(options: {
      tx: AppTx;
      actor: Actor;
      workspaceId: string;
      selector: Selector;
    }) {
      const current = await requireWorkspaceInTransaction(
        options.tx,
        options.actor,
        options.workspaceId,
        "owner",
      );
      return read(options.tx, current.workspaceId, options.selector, {
        actorUserId: current.actor.userId,
        actorKind: "user",
      });
    },
    async withOriginalJobCredential<T>(
      _options: {
        tx: AppTx;
        context: Extract<PublishingOwnerContext, { kind: "service" }>;
        selector: Required<Selector>;
      },
      _run: (_value: never) => Promise<T>,
    ): Promise<never> {
      throw new IdentityError(
        "FORBIDDEN",
        "Instagram publication credentials require the genuine V3 factory; this capability is unavailable.",
      );
    },
  };
}
