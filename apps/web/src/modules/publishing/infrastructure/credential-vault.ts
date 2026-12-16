import "server-only";

import { IdentityError } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
  withWorkspaceMutation,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  requireServiceWorkspaceInTransaction,
  type ServiceCapability,
  type ServiceWorkspaceContext,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import type { LegacyCredentialPayload } from "../application/credential-payload";
import type { KeyringPort } from "../application/ports";
import {
  captureLegacyCredentialPayload,
  legacyCredentialProjection,
} from "./instagram-credential-codec";
import {
  type CredentialAuditActor,
  type CredentialPurpose,
  CredentialVaultError,
  createDurableCredentialVault,
  type DurableCredentialBinding,
} from "./secrets";

export type {
  CredentialAuditActor,
  CredentialPayload,
  CredentialPurpose,
  CredentialVaultError,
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
    payload: LegacyCredentialPayload,
  ): Promise<{ credentialRef: string; revision: number; keyId: string }>;
  load(
    binding: CredentialBinding,
    credentialRef: string,
  ): Promise<{
    payload: LegacyCredentialPayload;
    revision: number;
    keyId: string;
  } | null>;
  rotate(
    binding: CredentialBinding,
    credentialRef: string,
    expectedRevision: number,
  ): Promise<{ revision: number; keyId: string }>;
  replace(
    binding: CredentialBinding,
    credentialRef: string,
    expectedRevision: number,
    payload: LegacyCredentialPayload,
  ): Promise<{ revision: number; keyId: string }>;
  revoke(binding: CredentialBinding, credentialRef: string): Promise<void>;
}>;

function createScopeController() {
  let accepting = true;
  let active = true;
  let operationFailed = false;
  let operationFailure: unknown;
  const pending = new Set<Promise<unknown>>();
  return {
    isActive: () => active,
    canStart: () => active && accepting,
    track<T>(promise: Promise<T>): Promise<T> {
      if (!accepting)
        throw new CredentialVaultError(
          "CREDENTIAL_INVALID",
          "Credential access scope has ended.",
        );
      const tracked = promise.then((value) => {
        if (!active)
          throw new CredentialVaultError(
            "CREDENTIAL_INVALID",
            "Credential access scope has ended.",
          );
        return value;
      });
      pending.add(tracked);
      void tracked.then(
        () => pending.delete(tracked),
        (error: unknown) => {
          if (!operationFailed) {
            operationFailed = true;
            operationFailure = error;
          }
          pending.delete(tracked);
        },
      );
      return tracked;
    },
    async drain(): Promise<void> {
      accepting = false;
      while (pending.size) {
        await Promise.allSettled([...pending]);
      }
      if (operationFailed) throw operationFailure;
    },
    close(): void {
      accepting = false;
      active = false;
    },
  };
}

function scoped(
  tx: AppTx,
  workspaceId: string,
  actor: CredentialAuditActor,
  keyring: KeyringPort,
  options: { activeKeyId?: string; now?: () => Date },
  scope: ReturnType<typeof createScopeController>,
  allowedLoadPurposes?: ReadonlySet<CredentialPurpose>,
): ScopedCredentialVault {
  const vault = createDurableCredentialVault(keyring, options);
  const genericPayload = (payload: LegacyCredentialPayload) => {
    try {
      return captureLegacyCredentialPayload(payload);
    } catch {
      throw new CredentialVaultError(
        "CREDENTIAL_INVALID",
        "Publication credential variant requires its private producer.",
      );
    }
  };
  const bind = (binding: CredentialBinding): DurableCredentialBinding => ({
    ...binding,
    workspaceId,
  });
  const withinScope = <T>(operation: () => Promise<T>): Promise<T> => {
    if (!scope.canStart())
      return Promise.reject(
        new CredentialVaultError(
          "CREDENTIAL_INVALID",
          "Credential access scope has ended.",
        ),
      );
    let operationPromise: Promise<T>;
    try {
      operationPromise = operation();
    } catch {
      operationPromise = Promise.reject(
        new CredentialVaultError(
          "CREDENTIAL_STORAGE_UNAVAILABLE",
          "Credential operation could not be completed.",
        ),
      );
    }
    const safePromise = operationPromise.catch((error: unknown) => {
      if (error instanceof CredentialVaultError) throw error;
      throw new CredentialVaultError(
        "CREDENTIAL_STORAGE_UNAVAILABLE",
        "Credential operation could not be completed.",
      );
    });
    return scope.track(safePromise);
  };
  return {
    store: (binding, payload) =>
      withinScope(async () => {
        const snapshot = genericPayload(payload);
        return vault.store(tx, bind(binding), snapshot, actor);
      }),
    load: (binding, credentialRef) =>
      withinScope(async () => {
        if (allowedLoadPurposes && !allowedLoadPurposes.has(binding.purpose))
          return Promise.reject(
            new CredentialVaultError(
              "CREDENTIAL_INVALID",
              "This service cannot read that credential purpose.",
            ),
          );
        const loaded = await vault.load(
          tx,
          bind(binding),
          credentialRef,
          actor,
        );
        return loaded
          ? { ...loaded, payload: legacyCredentialProjection(loaded.payload) }
          : null;
      }),
    rotate: (binding, credentialRef, expectedRevision) =>
      withinScope(() =>
        vault.rotate(tx, bind(binding), credentialRef, expectedRevision, actor),
      ),
    replace: (binding, credentialRef, expectedRevision, payload) =>
      withinScope(async () => {
        const snapshot = genericPayload(payload);
        return vault.replace(
          tx,
          bind(binding),
          credentialRef,
          expectedRevision,
          snapshot,
          actor,
        );
      }),
    revoke: (binding, credentialRef) =>
      withinScope(() => vault.revoke(tx, bind(binding), credentialRef, actor)),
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
export type ReadOnlyServiceCredentialContext = Readonly<{
  vault: Pick<ScopedCredentialVault, "load">;
  tx: AppTx;
  context: ServiceWorkspaceContext;
}>;

async function runScoped<
  T,
  TContext extends { vault: ScopedCredentialVault },
>(input: {
  tx: AppTx;
  workspaceId: string;
  actor: CredentialAuditActor;
  keyring: KeyringPort;
  options: { activeKeyId?: string; now?: () => Date };
  allowedLoadPurposes?: ReadonlySet<CredentialPurpose>;
  context: Omit<TContext, "vault">;
  run: (context: TContext) => Promise<T>;
}): Promise<T> {
  const scope = createScopeController();
  let value: T | undefined;
  let callbackFailed = false;
  let callbackFailure: unknown;
  try {
    try {
      value = await input.run({
        ...input.context,
        vault: scoped(
          input.tx,
          input.workspaceId,
          input.actor,
          input.keyring,
          input.options,
          scope,
          input.allowedLoadPurposes,
        ),
      } as TContext);
    } catch (error) {
      callbackFailed = true;
      callbackFailure = error;
    }
    try {
      await scope.drain();
    } catch (error) {
      if (!callbackFailed) {
        callbackFailed = true;
        callbackFailure = error;
      }
    }
    if (callbackFailed) throw callbackFailure;
    return value as T;
  } finally {
    scope.close();
  }
}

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
    async withReadOnlyServiceTransaction<T>(
      tx: AppTx,
      context: ServiceWorkspaceContext,
      run: (scope: ReadOnlyServiceCredentialContext) => Promise<T>,
    ): Promise<T> {
      const purpose = context?.service?.purpose;
      if (
        purpose !== "publishing.jobs.run" &&
        purpose !== "advertising.jobs.run" &&
        purpose !== "performance.jobs.run"
      )
        throw new IdentityError(
          "FORBIDDEN",
          "Credential service is not allowed.",
        );
      assertServiceCapability(context.service, purpose);
      const current = await requireServiceWorkspaceInTransaction(
        tx,
        context.service,
        {
          workspaceId: context.workspaceId,
          initiatorUserId: context.initiatorUserId,
        },
        "owner",
      );
      if (context.role !== current.role)
        throw new IdentityError(
          "FORBIDDEN",
          "Current owner access is required.",
        );
      const allowedLoadPurposes = new Set<CredentialPurpose>(
        purpose === "performance.jobs.run"
          ? ["publishing", "advertising"]
          : purpose === "advertising.jobs.run"
            ? ["advertising"]
            : ["publishing"],
      );
      return runScoped<T, ServiceCredentialContext>({
        tx,
        workspaceId: current.workspaceId,
        actor: { actorUserId: null, actorKind: "system" },
        keyring,
        options,
        allowedLoadPurposes,
        context: { tx, context },
        run: (scope) =>
          run({
            ...scope,
            vault: Object.freeze({ load: scope.vault.load }),
          }),
      });
    },
    /**
     * Bind an existing caller-owned transaction to the genuine Identity actor
     * and current locked membership. The caller owns transaction lifetime;
     * this method never opens or commits a nested transaction.
     */
    withAuthorizedTransaction<T>(
      tx: AppTx,
      actor: Actor,
      workspaceId: string,
      required: "member" | "owner",
      run: (context: WorkspaceCredentialContext) => Promise<T>,
    ): Promise<T> {
      return (async () => {
        const context = await requireWorkspaceInTransaction(
          tx,
          actor,
          workspaceId,
          required,
        );
        return runScoped({
          tx,
          workspaceId: context.workspaceId,
          actor: { actorUserId: actor.userId, actorKind: "user" },
          keyring,
          options,
          context: { tx, context },
          run,
        });
      })();
    },
    withWorkspace<T>(
      actor: Actor,
      workspaceId: string,
      required: "member" | "owner",
      run: (context: WorkspaceCredentialContext) => Promise<T>,
    ): Promise<T> {
      return withWorkspaceMutation(
        actor,
        workspaceId,
        required,
        (tx, context) =>
          runScoped({
            tx,
            workspaceId: context.workspaceId,
            actor: { actorUserId: actor.userId, actorKind: "user" },
            keyring,
            options,
            context: { tx, context },
            run,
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
          runScoped({
            tx,
            workspaceId: context.workspaceId,
            actor: { actorUserId: null, actorKind: "system" },
            keyring,
            options,
            context: { tx, context },
            run,
          }),
      );
    },
  };
}
