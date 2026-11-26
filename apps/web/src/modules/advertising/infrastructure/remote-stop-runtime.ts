import "server-only";
import { randomUUID } from "node:crypto";
import { IdentityError } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import { type AppDb, type AppTx, getDb } from "@/lib/db";
import {
  assertServiceCapability,
  requireServiceWorkspaceInTransaction,
  type ServiceCapability,
  type ServiceWorkspaceContext,
} from "@/lib/jobs/service";
import type { KeyringPort } from "@/modules/publishing/application/ports";
import { createAdvertisingCredentialReference } from "@/modules/publishing/infrastructure/advertising-credential-reference";
import {
  retainOriginalDispatchResultInTransaction,
  retainOriginalPauseDispatchInTransaction,
} from "./dispatch-terminal-repository";
import { createConfiguredMetaCredentialKeyring } from "./meta-credentials";
import { createMetaStopProvider } from "./meta-stop-provider";
import {
  createRemoteStopBudget,
  type RemoteStopBudget,
  withRemoteStopTransaction,
} from "./remote-stop-budget";
import {
  beginRemoteStopObservationInTransaction,
  beginRemoteStopOwnerObservationInTransaction,
  getRemoteAdvertisingStopForOwnerInTransaction,
  retainRemoteStopObservationInTransaction,
  retainRemoteStopOwnerObservationInTransaction,
} from "./remote-stop-observations";
import {
  claimRemoteAdvertisingStopInTransaction,
  claimRemoteAdvertisingStopOwnerReadInTransaction,
  confirmRemoteAdvertisingStopInTransaction,
  loadRemoteAdvertisingStopForOwnerInTransaction,
  remoteStopJobInTransaction,
  storeRemoteAdvertisingStopReviewInTransaction,
} from "./remote-stop-repository";

export function createRemoteAdvertisingStopRuntime(input: {
  db: AppDb;
  keyring: KeyringPort;
  provider: ReturnType<typeof createMetaStopProvider>;
}) {
  const credentials = createAdvertisingCredentialReference({
    keyring: input.keyring,
  });
  const owner = <T>(
    actor: Actor,
    workspaceId: string,
    run: (tx: AppTx, current: WorkspaceContext) => Promise<T>,
    clock: RemoteStopBudget = createRemoteStopBudget(),
  ) =>
    withRemoteStopTransaction(input.db, clock, async (tx) =>
      run(
        tx,
        await requireWorkspaceInTransaction(tx, actor, workspaceId, "owner"),
      ),
    );
  return {
    async review(
      actor: Actor,
      workspaceId: string,
      campaignId: string,
      command: unknown,
    ) {
      const clock = createRemoteStopBudget();
      const prepared = await owner(
        actor,
        workspaceId,
        async (tx, current) => {
          const facts = await loadRemoteAdvertisingStopForOwnerInTransaction(
            tx,
            current,
            campaignId,
            command,
          );
          const credential = await credentials.readForOwner({
            tx,
            actor: current.actor,
            workspaceId,
            credentialRef: facts.credentialRef,
            requiredScope: "ads_management",
          });
          if (!credential)
            throw new IdentityError(
              "PROVIDER_UNAVAILABLE",
              "Current Meta management access is unavailable; local cancellation remains available.",
            );
          return { facts, token: credential.accessToken };
        },
        clock,
      );
      clock.assert();
      const read = await input.provider.readCampaign({
        token: prepared.token,
        accountId: prepared.facts.remoteAccountId,
        campaignId: prepared.facts.remoteCampaignId,
        signal: clock.signal,
      });
      clock.assert();
      if (!read.target)
        throw new IdentityError(
          "PROVIDER_UNAVAILABLE",
          read.safeReason ?? "The exact Meta campaign could not be verified.",
        );
      const target = read.target;
      return owner(
        actor,
        workspaceId,
        (tx, current) =>
          storeRemoteAdvertisingStopReviewInTransaction(
            tx,
            current,
            prepared.facts,
            target,
          ),
        clock,
      );
    },
    confirm(
      actor: Actor,
      workspaceId: string,
      campaignId: string,
      command: unknown,
    ) {
      return owner(actor, workspaceId, (tx, current) =>
        confirmRemoteAdvertisingStopInTransaction(
          tx,
          current,
          campaignId,
          command,
          async (sameTx, sameOwner, credentialRef) =>
            !!(await credentials.readForOwner({
              tx: sameTx,
              actor: sameOwner.actor,
              workspaceId: sameOwner.workspaceId,
              credentialRef,
              requiredScope: "ads_management",
            })),
        ),
      );
    },
    status(actor: Actor, workspaceId: string, campaignId: string) {
      return owner(actor, workspaceId, (tx, current) =>
        getRemoteAdvertisingStopForOwnerInTransaction(tx, current, campaignId),
      );
    },
    async reconcile(actor: Actor, workspaceId: string, campaignId: string) {
      const clock = createRemoteStopBudget();
      const prepared = await owner(
        actor,
        workspaceId,
        async (tx, current) => {
          const claim = await claimRemoteAdvertisingStopOwnerReadInTransaction(
            tx,
            current,
            campaignId,
            randomUUID(),
          );
          if (!claim) return null;
          const credential = await credentials.readForOwner({
            tx,
            actor: current.actor,
            workspaceId,
            credentialRef: claim.credentialRef,
            requiredScope: "ads_management",
          });
          if (!credential)
            throw new IdentityError(
              "PROVIDER_UNAVAILABLE",
              "Current Meta management access is unavailable; local cancellation remains available.",
            );
          const ticket = await beginRemoteStopOwnerObservationInTransaction(
            tx,
            current,
            claim,
          );
          return { claim, ticket, token: credential.accessToken };
        },
        clock,
      );
      if (!prepared)
        return {
          busy: true,
          status: await owner(
            actor,
            workspaceId,
            (tx, current) =>
              getRemoteAdvertisingStopForOwnerInTransaction(
                tx,
                current,
                campaignId,
              ),
            clock,
          ),
        };
      clock.assert();
      const read = await input.provider.readCampaign({
        token: prepared.token,
        accountId: prepared.claim.remoteAccountId,
        campaignId: prepared.claim.remoteCampaignId,
        signal: clock.signal,
      });
      const evidence = await withRemoteStopTransaction(input.db, clock, (tx) =>
        retainRemoteStopOwnerObservationInTransaction(
          tx,
          prepared.ticket,
          read.target,
        ),
      );
      return {
        busy: false,
        ...evidence,
        status: await owner(
          actor,
          workspaceId,
          (tx, current) =>
            getRemoteAdvertisingStopForOwnerInTransaction(
              tx,
              current,
              campaignId,
            ),
          clock,
        ),
      };
    },
    async run(
      capability: ServiceCapability,
      stopId: string,
      options: { budgetMs?: number; readOnly?: boolean } = {},
    ) {
      assertServiceCapability(capability, "advertising.jobs.run");
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(
          stopId,
        )
      )
        throw new IdentityError(
          "VALIDATION_ERROR",
          "A valid stop ID is required.",
        );
      const clock = createRemoteStopBudget(options.budgetMs);
      const job = await withRemoteStopTransaction(input.db, clock, (tx) =>
        remoteStopJobInTransaction(tx, capability, stopId),
      );
      if (!job) return { processed: false, reason: "unavailable" as const };
      const service = <T>(
        run: (tx: AppTx, current: ServiceWorkspaceContext) => Promise<T>,
      ) =>
        withRemoteStopTransaction(input.db, clock, async (tx) =>
          run(
            tx,
            await requireServiceWorkspaceInTransaction(
              tx,
              capability,
              job,
              "owner",
            ),
          ),
        );
      const claim = await service((tx, current) =>
        claimRemoteAdvertisingStopInTransaction(tx, current, {
          stopId,
          workerId: randomUUID(),
          leaseMs: 60000,
          readOnly: options.readOnly,
        }),
      );
      if (!claim)
        return { processed: false, reason: "busy_or_superseded" as const };
      const credential = await service((tx, current) =>
        credentials.readForService({
          tx,
          context: current,
          credentialRef: claim.credentialRef,
        }),
      );
      if (!credential)
        return {
          processed: false,
          reason: "management_access_unavailable" as const,
        };
      clock.assert();
      // Disabled composition may read existing facts; it cannot reserve or issue PAUSED.
      if (
        claim.mode === "pause" &&
        input.provider.availability().pauseEnabled
      ) {
        const fresh = await input.provider.readCampaign({
          token: credential.accessToken,
          accountId: claim.remoteAccountId,
          campaignId: claim.remoteCampaignId,
          signal: clock.signal,
        });
        clock.assert();
        if (!fresh.target)
          return {
            processed: false,
            reason: "exact_target_unavailable" as const,
          };
        const target = fresh.target;
        const original = await service(async (tx, current) => {
          const boundaryCredential = await credentials.readForService({
            tx,
            context: current,
            credentialRef: claim.credentialRef,
          });
          if (
            !boundaryCredential ||
            boundaryCredential.accessToken !== credential.accessToken
          )
            throw new IdentityError(
              "PROVIDER_UNAVAILABLE",
              "Meta management access changed before PAUSED reservation; review again.",
            );
          return retainOriginalPauseDispatchInTransaction(tx, current.service, {
            workspaceId: claim.workspaceId,
            stopId,
            workerId: claim.workerId,
            fence: claim.fence,
            target,
          });
        });
        let result: Awaited<ReturnType<typeof input.provider.pauseCampaign>>;
        try {
          clock.assert();
          result = await input.provider.pauseCampaign({
            token: credential.accessToken,
            target,
            signal: clock.signal,
          });
        } catch {
          result = {
            state: "unknown",
            safeError:
              "The original PAUSED response was not received; no retry was issued.",
          };
        }
        // Original private evidence survives auth loss; no new command or vault read occurs here.
        await withRemoteStopTransaction(input.db, clock, (tx) =>
          retainOriginalDispatchResultInTransaction(
            tx,
            capability,
            original,
            result,
          ),
        );
      }
      clock.assert();
      const ticket = await service((tx, current) =>
        beginRemoteStopObservationInTransaction(tx, current, {
          stopId,
          workerId: claim.workerId,
          fence: claim.fence,
        }),
      );
      clock.assert();
      const observed = await input.provider.readCampaign({
        token: credential.accessToken,
        accountId: claim.remoteAccountId,
        campaignId: claim.remoteCampaignId,
        signal: clock.signal,
      });
      const evidence = await withRemoteStopTransaction(input.db, clock, (tx) =>
        retainRemoteStopObservationInTransaction(
          tx,
          capability,
          ticket,
          observed.target,
        ),
      );
      return { processed: true, ...evidence };
    },
  };
}
export function configuredRemoteAdvertisingStopRuntime() {
  const keyring = createConfiguredMetaCredentialKeyring();
  return createRemoteAdvertisingStopRuntime({
    db: getDb(),
    keyring: keyring ?? { getKey: async () => null },
    provider: createMetaStopProvider({
      appId: process.env.META_ADS_APP_ID,
      appSecret: process.env.META_ADS_APP_SECRET,
      apiVersion: process.env.META_ADS_API_VERSION,
    }),
  });
}
