import "server-only";
import type { AppTx } from "@/lib/db";
import type { ServiceCapability } from "@/lib/jobs/service";
import type { SocialBillingEvidence } from "@/modules/billing/application/consumer-contracts";
import type {
  ContextInput,
  Example,
  Platform,
  SocialRequestKey,
  SocialScope,
} from "../domain/contracts";
import type { Operation, Purpose } from "../domain/operations";

// Internal contracts. The server derives this selection from the bound workspace.
export type SocialMode = ContextInput["mode"];
export type SocialSelection = Readonly<{
  platform: Platform;
  subject: ContextInput["brief"]["subject"];
}>;
export type SocialPermission = "read" | "write" | "generate" | "manage_grants";
export type SocialAccess = SocialScope & {
  datasetWorkspaceId: string;
  bindingVersion: number;
  membershipVersion: number;
  permission: SocialPermission;
};

export type SocialOperationId = Readonly<{
  workspaceId: string;
  actorId: string;
  operationId: string;
}>;

// Persist the initiator ID, never their Actor or session credentials.
export type SocialOperationBinding = SocialOperationId &
  Omit<SocialRequestKey, "actor" | "purpose" | "use" | "target"> &
  SocialSelection & {
    mode: SocialMode;
    briefRevision: string;
    briefHeadVersion: number;
    bindingVersion: number;
    modelManifestVersion: string;
    stagePlanVersion: string;
    policyVersion: string;
    quoteId: string;
    requestHash: string; // Billing hash, distinct from the Creative inputHash.
  } & (
    | {
        use: "generation";
        target: null;
        purpose: Exclude<Purpose, "recovery_prepare">;
      }
    | {
        use: "revision_recovery";
        target: NonNullable<ContextInput["target"]>;
        purpose: "recovery_prepare" | "validate";
      }
  );

export type SocialAttemptReceipt = SocialOperationId &
  Operation["admitted"][number] & {
    attemptId: string;
    inputTokens: number | null;
    outputTokens: number | null;
    reservationId: string;
    lease: string;
    operationVersion: number;
    requestedModelId: string;
    servedModelId: string | null;
    providerResponseId: string | null;
  };

export type SocialDeliveryReceipt = SocialOperationId &
  SocialBillingEvidence & {
    inputHash: string;
    purpose: Purpose;
    operationVersion: number;
    settlementPolicyVersion: string;
    attemptIds: readonly string[];
  };

// A locator is only a lookup key. Authority must be checked in the same AppTx.
export type SocialSettlementLocator = SocialOperationId & {
  reservationId: string;
  evidenceId: string;
};

// A worker has no interactive session. Bind dispatch to the stored initiator.
export type SocialDispatchAccess = SocialOperationId &
  Omit<SocialAccess, "actor" | "permission"> & { permission: "generate" };

export interface SocialIdentity {
  authorize(
    tx: AppTx,
    scope: SocialScope,
    permission: SocialPermission,
  ): Promise<SocialAccess>;
  authorizeDispatch(
    tx: AppTx,
    service: ServiceCapability,
    id: SocialOperationId,
  ): Promise<SocialDispatchAccess>;
}

export type SocialPreparation = Pick<
  ContextInput,
  | "brief"
  | "briefProcessing"
  | "facts"
  | "rules"
  | "exclusions"
  | "mandatoryRuleFingerprint"
> &
  (
    | { mode: "brand_only"; candidates: readonly [] }
    | { mode: "rag"; candidates: readonly Omit<Example, "relevant">[] }
  );

export const socialLimits = {
  inputTokens: 16_000,
  outputTokens: { prepare: 4_000, generate: 6_000, validate: 6_000 },
  queueSeconds: 600,
  previewSeconds: 1_800,
  workspaceCalls: 2,
  partialRetentionHours: 24,
} as const;

// Recovery allowances are totals for the operation, including all siblings.
export function socialStageBudget(purpose: Purpose, mode: SocialMode) {
  const generating = purpose === "full" || purpose === "refine";
  return {
    embeddings: purpose === "prepare" && mode === "rag" ? 1 : 0,
    generators: generating ? 1 : 0,
    generatorRecoveries: generating ? 1 : 0,
    checkers: purpose === "full" ? 3 : 1,
    checkerRecoveries: 1,
    deadlineSeconds: generating ? 480 : 180,
  } as const;
}

export type SocialBlocker =
  | "identity_workspace_bridge"
  | "brand_confirmed_purposes"
  | "creative_text_runner"
  | "billing_social_actions";

export type SocialHealth = Readonly<{
  workspaceId: string;
  deploymentId: string;
  modelManifestVersion: string;
  stagePlanVersion: string;
  settlementPolicyVersion: string;
  workerCheckedAt: number;
  settlementCheckedAt: number;
  expiresAt: number;
  enabledModes: readonly SocialMode[];
}>;

export interface SocialReadiness {
  // Read local, time-bounded operational evidence. GET must not run a live probe.
  health(tx: AppTx, access: SocialAccess): Promise<SocialHealth | null>;
  defaultSelection(
    tx: AppTx,
    access: SocialAccess,
  ): Promise<SocialSelection | null>;
  canRetrieve(
    tx: AppTx,
    access: SocialAccess,
    selection: SocialSelection,
  ): Promise<boolean>;
}

// Minimum interactive grants. These do not replace live workspace, subject,
// source, binding or funding checks. Retirement alone can outlive unbinding.
export const socialActionGrants = {
  read: ["read"],
  createBrief: ["write"],
  editOrSelect: ["read", "write"],
  capabilities: ["read", "generate"],
  paid: ["read", "generate"],
  confirm: ["read", "write", "generate"],
  retire: ["write"],
  administer: ["manage_grants"],
} as const satisfies Record<string, readonly SocialPermission[]>;

// A proof applies to one mode only. Persist independent consumer timestamps
// and compare the expected identity before deriving enabledModes for v1.
export type SocialModeHealth = Omit<SocialHealth, "enabledModes"> & {
  readonly platform: SocialSelection["platform"];
  readonly identity: import("../domain/contracts").SocialModelIdentity;
};

// A locator for verified, late evidence. It confers no settlement authority.
export type SocialLateEvidenceLocator = SocialSettlementLocator &
  Pick<SocialAttemptReceipt, "attemptId" | "lease" | "operationVersion"> &
  Pick<SocialOperationBinding, "inputHash" | "requestHash">;
