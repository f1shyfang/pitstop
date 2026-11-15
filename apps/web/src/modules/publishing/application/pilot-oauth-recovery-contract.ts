import { z } from "zod";

export const pilotOAuthRecoveryRevision = z
  .string()
  .regex(/^[1-9][0-9]{0,15}$/u)
  .refine((value) => BigInt(value) <= BigInt("9000000000000000"));
export const pilotOAuthRecoveryQuerySchema = z.strictObject({
  limit: z.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).max(512).optional(),
});
export const pilotOAuthRecoveryResumeSchema = z.strictObject({
  expectedFlowRevision: pilotOAuthRecoveryRevision,
});
export type PilotOAuthRecoveryQuery = z.input<
  typeof pilotOAuthRecoveryQuerySchema
>;
export type PilotOAuthRecoveryItem = Readonly<{
  flowId: string;
  revision: string;
  provider: "tiktok" | "instagram" | "youtube" | "linkedin";
  mode: "connect" | "refresh" | "restore";
  connectionId: string;
  phase: "pending" | "selecting" | "exchanging" | "exchange_unknown";
  expiresAt: string;
  actions: Readonly<{
    resumeAuthorization: boolean;
    chooseAccount: boolean;
    cancelKnown: boolean;
  }>;
  blockedReason:
    | null
    | "original_session_required"
    | "retained_key_unavailable"
    | "expired"
    | "original_allocation_unavailable"
    | "outcome_unknown";
}>;
export type PilotOAuthRecoveryPage = Readonly<{
  items: readonly PilotOAuthRecoveryItem[];
  nextCursor: string | null;
}>;

export const pilotOAuthExpiryRequestSchema = z.strictObject({
  maxFlows: z.number().int().min(1).max(50).default(25),
  maxRuntimeMs: z.number().int().min(1).max(30_000).default(5_000),
});
export type PilotOAuthExpiryRequest = z.input<
  typeof pilotOAuthExpiryRequestSchema
>;
export type PilotOAuthExpiryResult = Readonly<{
  scanned: number;
  closed: number;
  unchanged: number;
  blocked: number;
  budgetExhausted: boolean;
}>;
