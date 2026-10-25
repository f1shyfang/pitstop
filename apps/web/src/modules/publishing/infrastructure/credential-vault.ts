import "server-only";

import type { AppTx } from "@/lib/db";
import {
  withServiceWorkspaceMutation,
  type ServiceWorkspaceContext,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { withWorkspaceMutation, type WorkspaceContext } from "@/lib/auth/workspace";
import type { Actor } from "@/lib/auth/actor";
import {
  createDurableCredentialVault,
  type CredentialAuditActor,
  type CredentialPurpose,
  type CredentialPayload,
  type DurableCredentialBinding,
} from "./secrets";
import type { KeyringPort } from "../application/ports";

export type {
  CredentialAuditActor,
  CredentialPurpose,
  CredentialPayload,
  DurableCredentialBinding,
} from "./secrets";

export type CredentialBinding = Readonly<{
  provider: string;
  purpose: CredentialPurpose;
  subjectRef: string;
}>;

export type ScopedCredentialVault = Readonly<{
  store(
    binding: CredentialBinding,
    payload: CredentialPayload,
  ): Promise<{ credentialRef: string; revision: number; keyId: string }>;
  load(
    binding: CredentialBinding,
    credentialRef: string,
  ): Promise<{ payload: CredentialPayload; revision: number; keyId: string } | null>;
  rotate(
    binding: CredentialBinding,
    credentialRef: string,
    expectedRevision: number,
  ): Promise<{ revision: number; keyId: string }>;
  replace(
    binding: CredentialBinding,
    credentialRef: string,
    expectedRevision: number,
    payload: CredentialPayload,
  ): Promise<{ revision: number; keyId: string }>;
  revoke(binding: CredentialBinding, credentialRef: string): Promise<void>;
}>;

function scoped(
  tx: AppTx,
  workspaceId: string,
  actor: CredentialAuditActor,
  keyring: KeyringPort,
  options: { activeKeyId?: string; now?: () => Date },
): ScopedCredentialVault {
  const vault = createDurableCredentialVault(keyring, options);
  const bind = (binding: CredentialBinding): DurableCredentialBinding => ({
    ...binding,
    workspaceId,
  });
  return {
    store: (binding, payload) => vault.store(tx, bind(binding), payload, actor),
    load: (binding, credentialRef) =>
      vault.load(tx, bind(binding), credentialRef, actor),
    rotate: (binding, credentialRef, expectedRevision) =>
      vault.rotate(tx, bind(binding), credentialRef, expectedRevision, actor),
    replace: (binding, credentialRef, expectedRevision, payload) =>
      vault.replace(
        tx,
        bind(binding),
        credentialRef,
        expectedRevision,
        payload,
        actor,
      ),
    revoke: (binding, credentialRef) =>
      vault.revoke(tx, bind(binding), credentialRef, actor),
  };
}

export type WorkspaceCredentialContext = Readonly<{
  vault: ScopedCredentialVault;
  tx: AppTx;
  context: WorkspaceContext;
}>;
export type ServiceCredentialContext = Readonly<{
  vault: ScopedCredentialVault;
  tx: AppTx;
  context: ServiceWorkspaceContext;
}>;

/**
 * Every exposed credential operation is bound to Identity's current, locked
 * workspace transaction. Consumers can keep their own writes atomic by using
 * the AppTx passed in the same callback.
 */
export function createCredentialVault(
  keyring: KeyringPort,
  options: { activeKeyId?: string; now?: () => Date } = {},
) {
  return {
    withWorkspace<T>(
      actor: Actor,
      workspaceId: string,
      required: "member" | "owner",
      run: (context: WorkspaceCredentialContext) => Promise<T>,
    ): Promise<T> {
      return withWorkspaceMutation(actor, workspaceId, required, (tx, context) =>
        run({
          tx,
          context,
          vault: scoped(
            tx,
            context.workspaceId,
            { actorUserId: actor.userId, actorKind: "user" },
            keyring,
            options,
          ),
        }),
      );
    },
    withService<T>(
      capability: ServiceCapability,
      job: { workspaceId: string; initiatorUserId: string },
      required: "member" | "owner",
      run: (context: ServiceCredentialContext) => Promise<T>,
    ): Promise<T> {
      return withServiceWorkspaceMutation(
        capability,
        job,
        required,
        (tx, context) =>
          run({
            tx,
            context,
            vault: scoped(
              tx,
              context.workspaceId,
              { actorUserId: null, actorKind: "system" },
              keyring,
              options,
            ),
          }),
      );
    },
  };
}
