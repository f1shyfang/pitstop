import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { appendAuditReturningId } from "@/lib/audit";
import type { Actor } from "@/lib/auth/actor";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { ServiceCapability } from "@/lib/jobs/service";
import type {
  PilotConnectionOwnerScope,
  PilotPublishingConnectionFactory,
} from "@/modules/billing/application/pilot-publishing-connection-contract";
import { workspaceId as checkedWorkspaceId } from "@/modules/identity/domain/ids";
import { PublishingError } from "../domain/errors";
import { YOUTUBE_CONNECT_SCOPES } from "../domain/youtube-scopes";
import { OAuthExchangeError } from "../infrastructure/oauth-protocols";
import {
  openPilotStartResponse,
  pilotOAuthFingerprint,
  sealPilotStartResponse,
} from "../infrastructure/pilot-oauth-cryptography";
import { writeKnownPilotOAuthNegativeResultInTransaction } from "../infrastructure/pilot-oauth-negative-result";
import {
  bindingFromPilotFlow,
  type PilotFlow,
  PilotOAuthRepository,
} from "../infrastructure/pilot-oauth-repository";
import { createDurableCredentialVault } from "../infrastructure/secrets";
import {
  type ProviderName,
  ProviderRequestNotStartedError,
} from "../infrastructure/transport";
import type { CandidateMetadata } from "./oauth-candidates";
import { hashOAuthState, newOAuthState } from "./oauth-maintenance";
import type { ConnectionProtocolPort, KeyringPort } from "./ports";

const providerSchema = z.enum(["tiktok", "instagram", "youtube", "linkedin"]);
const revision = z
  .string()
  .regex(/^[1-9][0-9]{0,15}$/u)
  .refine((v) => BigInt(v) <= BigInt("9000000000000000"));
const requestKey = z
  .string()
  .min(16)
  .max(128)
  .regex(/^[!-~]+$/u);
export const pilotOAuthStartSchema = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("connect"), requestKey }),
  z.strictObject({
    mode: z.enum(["refresh", "restore"]),
    requestKey,
    connectionId: z.uuid(),
    expectedAccountRevision: revision,
  }),
]);
export type PilotOAuthStartCommand = z.infer<typeof pilotOAuthStartSchema>;
export const pilotOAuthSelectSchema = z.strictObject({
  providerSubject: z.string().min(1).max(256),
  expectedFlowRevision: revision,
});
export const pilotOAuthDisconnectSchema = z.strictObject({
  requestKey,
  expectedAccountRevision: revision,
});
export const pilotOAuthCancelSchema = z.strictObject({
  expectedFlowRevision: revision,
});
type WithOwner = <T>(
  actor: Actor,
  workspaceId: string,
  run: (tx: AppTx, current: WorkspaceContext) => Promise<T>,
) => Promise<T>;
type CommandIdentity = {
  provider: ProviderName;
  mode: "connect" | "refresh" | "restore";
  connectionId?: string;
  expectedAccountRevision?: string;
};
export type PilotOAuthDependencies = Readonly<{
  withOwner: WithOwner;
  withTerminal: <T>(
    run: (tx: AppTx, capability: ServiceCapability) => Promise<T>,
  ) => Promise<T>;
  factory: PilotPublishingConnectionFactory;
  keyring: KeyringPort | null;
  configured(provider: ProviderName): boolean;
  sessionBinding(
    current: WorkspaceContext,
    keyId?: string,
  ): Promise<{ hash: string; keyId: string }>;
  commandDigest(
    current: WorkspaceContext,
    command: CommandIdentity,
    keyId?: string,
  ): Promise<{ hash: string; keyId: string }>;
  disconnectDigest(
    current: WorkspaceContext,
    command: { connectionId: string; expectedAccountRevision: string },
    keyId?: string,
  ): Promise<{ hash: string; keyId: string }>;
  protocol(
    provider: ProviderName,
    budget?: { deadlineAtMs: number; callerAbortSignal?: AbortSignal },
  ): ConnectionProtocolPort;
  redirectUri(workspaceId: string, provider: ProviderName): string;
  resolveStateBinding(hash: string): Promise<{
    workspaceId: string;
    actorUserId: string;
    provider: string;
    flowId: string;
  } | null>;
  now?: () => Date;
}>;
const scopes: Record<ProviderName, readonly string[]> = {
  tiktok: ["user.info.basic", "video.publish", "video.upload"],
  instagram: [
    "instagram_basic",
    "instagram_content_publish",
    "pages_show_list",
    "pages_read_engagement",
  ],
  youtube: YOUTUBE_CONNECT_SCOPES,
  linkedin: ["openid", "profile", "w_member_social", "w_organization_social"],
};
function conflict(message: string): never {
  throw new PublishingError("CONFLICT", message);
}
function unavailable(message: string): never {
  throw new PublishingError("PROVIDER_UNAVAILABLE", message);
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Connection command is invalid.",
    );
  return result.data;
}
function responseBinding(f: PilotFlow) {
  return {
    workspaceId: f.workspaceId,
    actorId: f.actorId,
    flowId: f.id,
    provider: f.provider,
    sessionHash: f.sessionHash,
  };
}
function publicCandidates(f: PilotFlow, at: Date) {
  // An expired flow still needs its revision for explicit cancellation.
  const choices = Date.parse(f.expiresAt) > at.getTime() ? f.candidates : [];
  return {
    status: "selecting" as const,
    flowId: f.id,
    revision: f.revision,
    expiresAt: f.expiresAt,
    candidates: choices.map(
      ({ providerSubject, displayName, handle, capabilities }) => ({
        providerSubject,
        displayName,
        handle,
        capabilities,
      }),
    ),
  };
}
function subjectHash(subject: string) {
  return createHash("sha256").update(subject).digest("hex");
}

export function createPilotOAuthConnectionService(
  deps: PilotOAuthDependencies,
) {
  const now = deps.now ?? (() => new Date());
  function keyring() {
    if (!deps.keyring)
      return unavailable("Credential encryption is unavailable.");
    return deps.keyring;
  }
  async function session(current: WorkspaceContext, f: PilotFlow) {
    if (
      current.actor.userId !== f.actorId ||
      (await deps.sessionBinding(current, f.sessionKeyId)).hash !==
        f.sessionHash
    )
      conflict("OAuth must continue in the original owner's session.");
  }
  async function owner<T>(
    actor: Actor,
    wid: string,
    run: (
      tx: AppTx,
      current: WorkspaceContext,
      scope: PilotConnectionOwnerScope,
      repo: PilotOAuthRepository,
    ) => Promise<T>,
  ) {
    return deps.withOwner(actor, wid, (tx, current) =>
      deps.factory.withOwnerInTransaction(tx, current, (scope) =>
        run(tx, current, scope, new PilotOAuthRepository(tx, wid)),
      ),
    );
  }
  async function start(
    actor: Actor,
    wid: string,
    rawProvider: string,
    input: unknown,
  ) {
    const provider = parse(providerSchema, rawProvider),
      command = parse(pilotOAuthStartSchema, input);
    return owner(actor, wid, async (tx, current, scope, repo) => {
      const previous = await repo.flowByRequest(
        actor.userId,
        command.requestKey,
      );
      const identity: CommandIdentity = {
        provider,
        mode: command.mode,
        ...(command.mode === "connect"
          ? {}
          : {
              connectionId: command.connectionId,
              expectedAccountRevision: command.expectedAccountRevision,
            }),
      };
      if (previous) {
        await session(current, previous);
        const digest = await deps.commandDigest(
          current,
          identity,
          previous.sessionKeyId,
        );
        if (
          previous.provider !== provider ||
          previous.mode !== command.mode ||
          digest.hash !== previous.requestDigest
        )
          conflict(
            "This request key belongs to a different connection command.",
          );
        return openPilotStartResponse(
          keyring(),
          previous.startResponseKeyId,
          responseBinding(previous),
          previous.startResponse,
        );
      }
      if (!deps.configured(provider))
        unavailable("Provider authorization is not configured.");
      if (command.mode !== "connect") {
        const account = await repo.account(command.connectionId);
        if (
          !account ||
          account.provider !== provider ||
          account.revision !== command.expectedAccountRevision ||
          (command.mode === "restore") !== (account.status === "disabled")
        )
          conflict("The reconnect target changed. Reload this account.");
      }
      const binding = await deps.sessionBinding(current),
        digest = await deps.commandDigest(current, identity, binding.keyId);
      const flowId = randomUUID(),
        connectionId =
          command.mode === "connect" ? randomUUID() : command.connectionId;
      const prepared = await scope.prepareStartInTransaction(tx, current, {
        operationId: flowId,
        flowId,
        connectionId,
        requestKey: command.requestKey,
        requestDigest: digest.hash,
        provider,
        sessionBindingHash: binding.hash,
        sessionBindingKeyId: binding.keyId,
        ...(command.mode === "connect"
          ? { mode: "connect" as const }
          : {
              mode: command.mode,
              expectedAccountRevision: command.expectedAccountRevision,
            }),
      });
      if (prepared.state === "blocked")
        unavailable(
          prepared.reason === "exhausted"
            ? "All five pilot connection slots are in use or held."
            : "Publishing connection opening must be verified before connecting.",
        );
      if (prepared.state !== "prepared")
        conflict(
          "The original connection request must be replayed from its persisted response.",
        );
      const state = newOAuthState(),
        expiresAt = new Date(now().getTime() + 600_000).toISOString();
      const authorizationUrl = deps
        .protocol(provider)
        .buildAuthorizationUrl({
          state: state.value,
          redirectUri: deps.redirectUri(wid, provider),
          scopes: scopes[provider],
        })
        .toString();
      const response = {
        authorizationUrl,
        expiresAt,
        flowId,
        revision: "1" as const,
      };
      const encryptedResponse = await sealPilotStartResponse(
        keyring(),
        binding.keyId,
        {
          workspaceId: wid,
          actorId: actor.userId,
          flowId,
          provider,
          sessionHash: binding.hash,
        },
        response,
      );
      await repo.insertFlow({
        binding: prepared.binding,
        provider,
        stateHash: state.hash,
        expiresAt,
        sessionHash: binding.hash,
        sessionKeyId: binding.keyId,
        requestKey: command.requestKey,
        encryptedResponse,
        responseKeyId: binding.keyId,
      });
      const auditId = await appendAuditReturningId(tx, {
        workspaceId: current.workspaceId,
        actorUserId: actor.userId,
        actorKind: "user",
        action: "publishing.connection.pilot_started",
        targetType: "oauth_flow",
        targetId: flowId,
        metadata: { mode: command.mode },
      });
      const proof = await scope.verifyStartInTransaction(
        tx,
        current,
        prepared.prepared,
        auditId,
      );
      await scope.commitStartInTransaction(
        tx,
        current,
        prepared.prepared,
        proof,
      );
      return response;
    });
  }
  async function revokeCandidate(
    tx: AppTx,
    current: WorkspaceContext | null,
    f: PilotFlow,
    candidate: CandidateMetadata,
  ) {
    const changed = await new PilotOAuthRepository(
      tx,
      f.workspaceId,
    ).revokeCredential(
      f.provider,
      candidate.credentialSubjectRef,
      candidate.credentialRef,
    );
    if (changed.length)
      await credentialAudit(tx, current, f, candidate.credentialRef);
  }
  async function credentialAudit(
    tx: AppTx,
    current: WorkspaceContext | null,
    f: { workspaceId: string },
    id: string,
  ) {
    await appendAuditReturningId(tx, {
      workspaceId: checkedWorkspaceId(f.workspaceId),
      actorUserId: current?.actor.userId ?? null,
      actorKind: current ? "user" : "system",
      action: "publishing.credential.accessed",
      targetType: "credential",
      targetId: id,
      metadata: { purpose: "publishing", operation: "revoke" },
    });
  }
  function baseResult(
    f: PilotFlow,
    kind: string,
    reason: string,
    auditId: string,
    authority: "owner" | "terminal",
  ) {
    return {
      id: randomUUID(),
      workspace_id: f.workspaceId,
      operation_id: f.operationId,
      connection_id: f.connectionId,
      flow_id: f.id,
      grant_id: f.grantId,
      allocation_id: f.allocationId,
      generation: f.generation,
      reservation_id: f.reservationId,
      actor_id: f.actorId,
      authority,
      session_hash: f.sessionHash,
      session_key_id: null,
      kind,
      reason,
      source_flow_revision: f.revision,
      flow_revision: String(BigInt(f.revision) + BigInt(1)),
      source_flow_status: f.status,
      exchange_fence: f.exchangeFence,
      provider_outcome_hash: f.discoveryHash,
      previous_account_revision: null,
      account_revision: null,
      provider_subject_hash: null,
      credential_id: null,
      candidate_credential_id: null,
      previous_credential_id: null,
      request_key: f.requestKey,
      request_digest: f.requestDigest,
      intent_hash: f.intentHash,
      audit_id: auditId,
      effect_id: kind === "refresh_failed" ? null : randomUUID(),
    };
  }
  async function writeFailure(
    tx: AppTx,
    current: WorkspaceContext | null,
    f: PilotFlow,
    reason: string,
    observedHash: string | null,
  ) {
    return writeKnownPilotOAuthNegativeResultInTransaction(
      tx,
      current,
      f,
      reason,
      observedHash,
    );
  }
  async function failure(
    actor: Actor,
    f: PilotFlow,
    reason: string,
    observedHash: string | null,
  ) {
    try {
      await owner(actor, f.workspaceId, async (tx, current, scope) => {
        await session(current, f);
        const result = await writeFailure(tx, current, f, reason, observedHash);
        const proof = await scope.verifyResultInTransaction(tx, current, {
          workspaceId: f.workspaceId,
          connectionId: f.connectionId,
          resultId: result.resultId,
          expectedAllocationGeneration: f.generation,
        });
        await scope.applyResultInTransaction(tx, current, proof);
      });
    } catch (ownerError) {
      // A revoked original owner may close only durable original negative facts.
      // The purpose capability and Billing factory independently constrain this.
      await deps
        .withTerminal((tx, capability) =>
          deps.factory.withOriginalTerminalInTransaction(
            tx,
            capability,
            bindingFromPilotFlow(f),
            async (scope) => {
              const result = await writeFailure(
                tx,
                null,
                f,
                reason,
                observedHash,
              );
              const proof = await scope.verifyCleanupInTransaction(
                tx,
                capability,
                {
                  workspaceId: f.workspaceId,
                  connectionId: f.connectionId,
                  resultId: result.resultId,
                  expectedAllocationGeneration: f.generation,
                },
              );
              await scope.applyCleanupInTransaction(tx, capability, proof);
            },
          ),
        )
        .catch(() => {
          throw ownerError;
        });
    }
  }
  async function locate(actor: Actor, rawProvider: string, state: string) {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(state))
      throw new PublishingError("VALIDATION_ERROR", "OAuth state is invalid.");
    const provider = parse(providerSchema, rawProvider),
      hash = hashOAuthState(state);
    const binding = await deps.resolveStateBinding(hash);
    if (
      !binding ||
      binding.provider !== provider ||
      binding.actorUserId !== actor.userId
    )
      conflict("OAuth state does not belong to this session.");
    return { ...binding, provider, hash };
  }
  async function callback(
    actor: Actor,
    rawProvider: string,
    input: { state: string; code: string },
    options: { signal?: AbortSignal; maxRuntimeMs?: number } = {},
  ) {
    const requestedRuntime = options.maxRuntimeMs ?? 25_000;
    if (!Number.isFinite(requestedRuntime) || requestedRuntime <= 0)
      throw new PublishingError(
        "VALIDATION_ERROR",
        "OAuth runtime budget must be finite and positive.",
      );
    if (
      !input.code ||
      input.code.length > 4096 ||
      [...input.code].some(
        (value) => value.charCodeAt(0) < 32 || value.charCodeAt(0) === 127,
      )
    )
      throw new PublishingError(
        "VALIDATION_ERROR",
        "OAuth authorization code is invalid.",
      );
    const binding = await locate(actor, rawProvider, input.state);
    const deadlineAtMs = now().getTime() + Math.min(30_000, requestedRuntime);
    const claimed = await owner(
      actor,
      binding.workspaceId,
      async (_tx, current, _scope, repo) => {
        const f = await repo.flow(binding.flowId);
        if (!f || f.stateHash !== binding.hash)
          conflict("OAuth state is invalid.");
        await session(current, f);
        if (f.status === "selecting")
          return { replayed: publicCandidates(f, now()) };
        if (f.status === "complete")
          return {
            replayed: {
              status: "complete" as const,
              accountId: f.connectionId,
            },
          };
        if (f.status !== "pending")
          conflict(
            "OAuth exchange is already claimed or uncertain. Start a new authorization only after reconciliation.",
          );
        if (new Date(f.expiresAt).getTime() <= now().getTime())
          return { expired: f };
        if (!(await repo.dispatchBindingIsActive(f))) return { blocked: f };
        if (!deps.configured(binding.provider))
          unavailable("Provider authorization is not configured.");
        const live = await repo.claim(
          f,
          randomUUID(),
          new Date(now().getTime() + 30_000).toISOString(),
        );
        return { flow: live };
      },
    );
    if ("replayed" in claimed) return claimed.replayed;
    if ("expired" in claimed && claimed.expired) {
      await failure(actor, claimed.expired, "pending_expired", null);
      return { status: "denied" as const };
    }
    if ("blocked" in claimed && claimed.blocked) {
      await failure(actor, claimed.blocked, "known_cleanup", null);
      return { status: "denied" as const };
    }
    if (!("flow" in claimed) || !claimed.flow)
      conflict("OAuth callback has no dispatch claim.");
    const f = claimed.flow;
    let tokenExchanged = false;
    let knownDiscoveryHash: string | null = null;
    try {
      // Recheck current owner/session after acknowledged claim, then enforce the
      // live budget after the final blocking authorization immediately at dispatch.
      await owner(actor, f.workspaceId, async (_tx, current, _scope, repo) => {
        await session(current, f);
        const actual = await repo.flow(f.id);
        if (
          actual?.revision !== f.revision ||
          actual.exchangeFence !== f.exchangeFence
        )
          conflict("OAuth dispatch claim changed.");
        if (!(await repo.dispatchBindingIsActive(f)))
          throw new ProviderRequestNotStartedError();
      });
      if (options.signal?.aborted || now().getTime() >= deadlineAtMs)
        throw new ProviderRequestNotStartedError();
      const protocol = deps.protocol(binding.provider, {
        deadlineAtMs,
        ...(options.signal ? { callerAbortSignal: options.signal } : {}),
      });
      const credential = await protocol.exchangeCode({
        code: input.code,
        redirectUri: deps.redirectUri(f.workspaceId, binding.provider),
      });
      tokenExchanged = true;
      const discovered = await protocol.discoverAccounts(credential);
      const observedHash = pilotOAuthFingerprint({
        flowId: f.id,
        fence: f.exchangeFence,
        outcome: "discovery",
        subjects: discovered.map((c) => subjectHash(c.providerSubject)),
      });
      knownDiscoveryHash = observedHash;
      const result = await owner(
        actor,
        f.workspaceId,
        async (tx, current, _scope, repo) => {
          await session(current, f);
          const actual = await repo.flow(f.id);
          if (
            !actual ||
            actual.revision !== f.revision ||
            actual.status !== "exchanging"
          )
            conflict("OAuth outcome no longer has its original claim.");
          if (options.signal?.aborted || now().getTime() >= deadlineAtMs)
            throw new ProviderRequestNotStartedError();
          const target =
            f.mode === "connect" ? null : await repo.account(f.connectionId);
          if (
            f.mode !== "connect" &&
            (!target || target.revision !== f.accountRevisionAtStart)
          )
            conflict("Reconnect target changed before attachment.");
          const accounts = target
            ? discovered.filter(
                (c) => c.providerSubject === target.providerSubject,
              )
            : discovered;
          if (!accounts.length) return null;
          const vault = createDurableCredentialVault(keyring(), { now });
          const metadata: CandidateMetadata[] = [];
          for (const candidate of accounts) {
            const credentialSubjectRef = `${f.id}:${subjectHash(candidate.providerSubject).slice(0, 32)}`;
            const stored = await vault.store(
              tx,
              {
                workspaceId: current.workspaceId,
                provider: f.provider,
                purpose: "publishing",
                subjectRef: credentialSubjectRef,
              },
              candidate.credential,
              { actorUserId: actor.userId, actorKind: "user" },
            );
            metadata.push({
              providerSubject: candidate.providerSubject,
              displayName: candidate.displayName,
              handle: candidate.handle,
              capabilities: candidate.capabilities,
              credentialRef: stored.credentialRef,
              credentialSubjectRef,
            });
          }
          return publicCandidates(
            await repo.saveCandidates(actual, metadata, observedHash),
            now(),
          );
        },
      );
      if (!result) {
        await failure(actor, f, "no_accounts", observedHash);
        return { status: "no_accounts" as const, candidates: [] };
      }
      return result;
    } catch (error) {
      if (
        !tokenExchanged &&
        (error instanceof ProviderRequestNotStartedError ||
          (error instanceof OAuthExchangeError &&
            error.effect === "definite_no_effect"))
      ) {
        await failure(
          actor,
          f,
          error instanceof ProviderRequestNotStartedError
            ? "known_cleanup"
            : "provider_rejected",
          pilotOAuthFingerprint({
            flowId: f.id,
            fence: f.exchangeFence,
            outcome:
              error instanceof ProviderRequestNotStartedError
                ? "verified_nonsubmission"
                : "definite_rejection",
          }),
        );
      } else if (knownDiscoveryHash) {
        await failure(actor, f, "known_cleanup", knownDiscoveryHash);
      } else {
        await deps
          .withTerminal((tx, capability) =>
            deps.factory.withOriginalTerminalInTransaction(
              tx,
              capability,
              bindingFromPilotFlow(f),
              async () => {
                await new PilotOAuthRepository(tx, f.workspaceId).markUnknown(
                  f,
                );
              },
            ),
          )
          .catch(() => {});
      }
      throw error;
    }
  }
  async function candidates(actor: Actor, wid: string, id: string) {
    return owner(actor, wid, async (_tx, current, _scope, repo) => {
      const f = await repo.flow(id);
      if (!f) conflict("OAuth flow was not found.");
      await session(current, f);
      if (f.status !== "selecting")
        conflict("OAuth account selection is not available.");
      return publicCandidates(f, now());
    });
  }
  async function deny(actor: Actor, rawProvider: string, state: string) {
    const bound = await locate(actor, rawProvider, state);
    const f = await owner(
      actor,
      bound.workspaceId,
      async (_tx, current, _scope, repo) => {
        const flow = await repo.flow(bound.flowId);
        if (!flow) conflict("OAuth flow was not found.");
        await session(current, flow);
        if (flow.status === "abandoned") return null;
        if (flow.status !== "pending")
          conflict("A denial cannot settle an in-flight or unknown exchange.");
        return flow;
      },
    );
    if (f) await failure(actor, f, "user_denied", null);
    return { status: "denied" as const };
  }
  async function select(actor: Actor, wid: string, id: string, input: unknown) {
    const command = parse(pilotOAuthSelectSchema, input);
    return owner(actor, wid, async (tx, current, scope, repo) => {
      const f = await repo.flow(id);
      if (!f) conflict("OAuth flow was not found.");
      await session(current, f);
      if (f.status === "complete" && f.terminalResultId) {
        const result = await repo.resultById(f.terminalResultId);
        if (
          String(result?.source_flow_revision) !==
            command.expectedFlowRevision ||
          result?.provider_subject_hash !== subjectHash(command.providerSubject)
        )
          conflict(
            "The original selection used a different subject or revision.",
          );
        return { status: "complete" as const, accountId: f.connectionId };
      }
      if (
        f.status !== "selecting" ||
        f.revision !== command.expectedFlowRevision ||
        new Date(f.expiresAt).getTime() <= now().getTime()
      )
        conflict("The selection changed or expired.");
      const selected = f.candidates.find(
        (c) => c.providerSubject === command.providerSubject,
      );
      if (!selected)
        conflict("The chosen account was not offered by this flow.");
      const previous =
        f.mode === "connect" ? null : await repo.account(f.connectionId);
      if (
        f.mode !== "connect" &&
        (!previous ||
          previous.revision !== f.accountRevisionAtStart ||
          previous.providerSubject !== selected.providerSubject)
      )
        conflict(
          "Reconnect must target the original account identity and revision.",
        );
      const duplicate = await repo.accountForSubject(
        f.provider,
        selected.providerSubject,
      );
      if (duplicate && duplicate !== f.connectionId)
        conflict(
          "This provider account is already connected. Reconnect that existing account.",
        );
      const vault = createDurableCredentialVault(keyring(), { now });
      const credential = await vault.load(
        tx,
        {
          workspaceId: current.workspaceId,
          provider: f.provider,
          purpose: "publishing",
          subjectRef: selected.credentialSubjectRef,
        },
        selected.credentialRef,
        { actorUserId: actor.userId, actorKind: "user" },
      );
      if (!credential)
        unavailable(
          "The selected credential is unavailable. Start a new authorization.",
        );
      const stored = await vault.store(
        tx,
        {
          workspaceId: current.workspaceId,
          provider: f.provider,
          purpose: "publishing",
          subjectRef: f.connectionId,
        },
        credential.payload,
        { actorUserId: actor.userId, actorKind: "user" },
      );
      if (previous?.credentialId) {
        const changed = await repo.revokeCredential(
          f.provider,
          f.connectionId,
          previous.credentialId,
        );
        if (changed.length)
          await credentialAudit(tx, current, f, previous.credentialId);
      }
      await repo.writeAccount({
        id: f.connectionId,
        provider: f.provider,
        subject: selected.providerSubject,
        displayName: selected.displayName,
        handle: selected.handle,
        scopes: credential.payload.scopes,
        capabilities: selected.capabilities,
        credentialId: stored.credentialRef,
        previousRevision: previous?.revision ?? null,
      });
      for (const candidate of f.candidates)
        await revokeCandidate(tx, current, f, candidate);
      const kind = f.mode === "connect" ? "attach" : f.mode;
      const auditId = await appendAuditReturningId(tx, {
        workspaceId: current.workspaceId,
        actorUserId: actor.userId,
        actorKind: "user",
        action: "publishing.connection.changed",
        targetType: "account",
        targetId: f.connectionId,
        metadata: { state: "connected" },
      });
      const values = {
        ...baseResult(
          f,
          kind,
          kind === "attach"
            ? "connected"
            : kind === "restore"
              ? "restored"
              : "refreshed",
          auditId,
          "owner",
        ),
        previous_account_revision: previous?.revision ?? null,
        account_revision: previous
          ? String(BigInt(previous.revision) + BigInt(1))
          : "1",
        provider_subject_hash: subjectHash(selected.providerSubject),
        credential_id: stored.credentialRef,
        candidate_credential_id: selected.credentialRef,
        previous_credential_id: previous?.credentialId ?? null,
      };
      await repo.insertResult(values);
      await repo.completeFlow(f, values.id, "complete", f.discoveryHash);
      const proof = await scope.verifyResultInTransaction(tx, current, {
        workspaceId: wid,
        connectionId: f.connectionId,
        resultId: values.id,
        expectedAllocationGeneration: f.generation,
      });
      await scope.applyResultInTransaction(tx, current, proof);
      return { status: "complete" as const, accountId: f.connectionId };
    });
  }
  async function opening(actor: Actor, wid: string) {
    return deps.withOwner(actor, wid, (tx, current) =>
      deps.factory.readOpeningInTransaction(tx, current),
    );
  }
  async function cancel(actor: Actor, wid: string, id: string, input: unknown) {
    const command = parse(pilotOAuthCancelSchema, input);
    const original = await owner(
      actor,
      wid,
      async (_tx, current, _scope, repo) => {
        const f = await repo.flow(id);
        if (!f) conflict("OAuth flow was not found.");
        await session(current, f);
        if (f.status === "abandoned" && f.terminalResultId) {
          const result = await repo.resultById(f.terminalResultId);
          if (
            String(result?.source_flow_revision) !==
            command.expectedFlowRevision
          )
            conflict("The original cancellation used another flow revision.");
          return null;
        }
        if (
          f.revision !== command.expectedFlowRevision ||
          !["pending", "selecting"].includes(f.status)
        )
          conflict(
            "An in-flight or unknown exchange cannot be cancelled as unsent work.",
          );
        return f;
      },
    );
    if (original) {
      const expired = new Date(original.expiresAt).getTime() <= now().getTime();
      const reason = expired
        ? original.status === "pending"
          ? "pending_expired"
          : "selection_expired"
        : "known_cleanup";
      await failure(actor, original, reason, original.discoveryHash);
    }
    return { status: "denied" as const };
  }
  async function recoverOpening(
    actor: Actor,
    wid: string,
    input: {
      operationId: string;
      expectedSnapshotSequence: string;
      disclosureVersion: "current-publishing-connections-v1";
    },
  ) {
    return deps.withOwner(actor, wid, (tx, current) =>
      deps.factory.recoverOpeningInTransaction(tx, current, input),
    );
  }
  async function disconnect(
    actor: Actor,
    wid: string,
    accountId: string,
    input: unknown,
  ) {
    const command = parse(pilotOAuthDisconnectSchema, input);
    const outcome = await owner(
      actor,
      wid,
      async (tx, current, scope, repo) => {
        const previous = await repo.disconnectReplay(
          actor.userId,
          command.requestKey,
        );
        const identity = {
          connectionId: accountId,
          expectedAccountRevision: command.expectedAccountRevision,
        };
        if (previous) {
          const keyId = String(previous.session_key_id),
            digest = await deps.disconnectDigest(current, identity, keyId),
            binding = await deps.sessionBinding(current, keyId);
          if (
            previous.connection_id !== accountId ||
            previous.previous_account_revision?.toString() !==
              command.expectedAccountRevision ||
            previous.request_digest !== digest.hash ||
            previous.session_hash !== binding.hash
          )
            conflict(
              "This request key belongs to a different disconnect command or session.",
            );
          return { accountId, provider: null, token: null, replayed: true };
        }
        const account = await repo.account(accountId);
        if (
          !account ||
          account.revision !== command.expectedAccountRevision ||
          account.status === "disabled"
        )
          conflict("The account changed. Reload before disconnecting.");
        const original = await scope.readAccountBindingInTransaction(
          tx,
          current,
          accountId,
        );
        if (!original)
          unavailable(
            "This historical account has no verified pilot inventory backing. Review the connection opening first.",
          );
        const digest = await deps.disconnectDigest(current, identity),
          binding = await deps.sessionBinding(current, digest.keyId);
        let token: string | null = null;
        // Provider revocation is optional. Local revocation must succeed even when
        // the provider or encryption configuration is unavailable.
        if (
          account.credentialId &&
          deps.keyring &&
          deps.configured(account.provider)
        ) {
          try {
            token =
              (
                await createDurableCredentialVault(deps.keyring, { now }).load(
                  tx,
                  {
                    workspaceId: current.workspaceId,
                    provider: account.provider,
                    purpose: "publishing",
                    subjectRef: account.id,
                  },
                  account.credentialId,
                  { actorUserId: actor.userId, actorKind: "user" },
                )
              )?.payload.accessToken ?? null;
          } catch {
            token = null;
          }
        }
        if (account.credentialId) {
          const changed = await repo.revokeCredential(
            account.provider,
            account.id,
            account.credentialId,
          );
          if (changed.length)
            await credentialAudit(
              tx,
              current,
              { workspaceId: wid },
              account.credentialId,
            );
        }
        await repo.disableAccount(account);
        const operationId = randomUUID(),
          resultId = randomUUID();
        const auditId = await appendAuditReturningId(tx, {
          workspaceId: current.workspaceId,
          actorUserId: actor.userId,
          actorKind: "user",
          action: "publishing.connection.changed",
          targetType: "account",
          targetId: accountId,
          metadata: { state: "disabled" },
        });
        await repo.insertResult({
          id: resultId,
          workspace_id: wid,
          operation_id: operationId,
          connection_id: accountId,
          flow_id: null,
          grant_id: original.grantId,
          allocation_id: original.allocationId,
          generation: original.generation,
          reservation_id: original.reservationId,
          actor_id: actor.userId,
          authority: "owner",
          session_hash: binding.hash,
          session_key_id: binding.keyId,
          kind: "disconnect",
          reason: "local_disconnected",
          source_flow_revision: null,
          flow_revision: null,
          source_flow_status: null,
          exchange_fence: null,
          provider_outcome_hash: null,
          previous_account_revision: account.revision,
          account_revision: String(BigInt(account.revision) + BigInt(1)),
          provider_subject_hash: subjectHash(account.providerSubject),
          credential_id: null,
          candidate_credential_id: null,
          previous_credential_id: account.credentialId,
          request_key: command.requestKey,
          request_digest: digest.hash,
          intent_hash: original.intentHash,
          audit_id: auditId,
          effect_id: randomUUID(),
        });
        const proof = await scope.verifyResultInTransaction(tx, current, {
          workspaceId: wid,
          connectionId: accountId,
          resultId,
          expectedAllocationGeneration: original.generation,
        });
        await scope.applyResultInTransaction(tx, current, proof);
        return {
          accountId,
          provider: account.provider,
          token,
          replayed: false,
        };
      },
    );
    if (outcome.replayed || !outcome.provider || !outcome.token)
      return {
        accountId,
        localAccessRevoked: true,
        providerRevocation: "not_available" as const,
        replayed: outcome.replayed,
      };
    try {
      await deps
        .protocol(outcome.provider, { deadlineAtMs: now().getTime() + 10_000 })
        .revoke({ token: outcome.token });
      return {
        accountId,
        localAccessRevoked: true,
        providerRevocation: "confirmed" as const,
        replayed: false,
      };
    } catch {
      return {
        accountId,
        localAccessRevoked: true,
        providerRevocation: "unknown" as const,
        replayed: false,
      };
    }
  }
  return {
    start,
    callback,
    candidates,
    deny,
    select,
    disconnect,
    opening,
    recoverOpening,
    cancel,
  };
}
