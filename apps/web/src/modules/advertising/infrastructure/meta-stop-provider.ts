import "server-only";
import { createHash, createHmac } from "node:crypto";
import type { ProviderStepResult } from "../domain/provider";

const approvedVersion = "v26.0";
const exactId = /^[1-9][0-9]{0,63}$/u;
const canonicalAccount = (value: string) => value.replace(/^act_/u, "");
let nextReadSequence = 0;
export function metaStopReadSequence() {
  return nextReadSequence;
}
const targetTag: unique symbol = Symbol("verified-meta-stop-target");
export type VerifiedMetaStopTarget = Readonly<{
  accountId: string;
  campaignId: string;
  configuredStatus: "PAUSED" | "ACTIVE";
  observedAt: string;
  [targetTag]: true;
}>;
const verifiedReadFacts = new WeakMap<
  VerifiedMetaStopTarget,
  Readonly<{
    accountId: string;
    campaignId: string;
    configuredStatus: "PAUSED" | "ACTIVE";
    observedAt: string;
    startedSequence: number;
  }>
>();
export function verifiedMetaStopTargetFacts(target: VerifiedMetaStopTarget) {
  return verifiedReadFacts.get(target) ?? null;
}
export type MetaStopTransport = (
  url: URL,
  options: RequestInit,
) => Promise<Response>;

/** Separate status-only adapter. Effects are disabled unless its server-owned
 * composition explicitly enables them; tests supply a controlled transport. */
export function createMetaStopProvider(
  config: {
    appId?: string;
    appSecret?: string;
    apiVersion?: string;
    effectsEnabled?: boolean;
  },
  transport: MetaStopTransport = fetch,
) {
  const version = config.apiVersion ?? approvedVersion;
  const configured =
    Boolean(config.appId && config.appSecret) && version === approvedVersion;
  const issued = new WeakMap<
    VerifiedMetaStopTarget,
    { tokenHash: string; observedAt: number }
  >();
  const tokenHash = (token: string) =>
    createHash("sha256").update(token).digest("hex");
  const proof = (token: string) =>
    createHmac("sha256", config.appSecret ?? "")
      .update(token)
      .digest("hex");
  function requestSignal(signal: AbortSignal) {
    return AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  }
  return {
    availability() {
      return {
        readable: configured,
        pauseEnabled: configured && config.effectsEnabled === true,
        apiVersion: version,
      };
    },
    async readCampaign(input: {
      token: string;
      accountId: string;
      campaignId: string;
      signal: AbortSignal;
    }): Promise<{
      target: VerifiedMetaStopTarget | null;
      safeReason?: string;
    }> {
      if (
        !configured ||
        !input.token ||
        !exactId.test(input.campaignId) ||
        !exactId.test(canonicalAccount(input.accountId))
      )
        return {
          target: null,
          safeReason: "The exact Meta campaign read is unavailable.",
        };
      try {
        const signal = requestSignal(input.signal);
        signal.throwIfAborted();
        const url = new URL(
          `https://graph.facebook.com/${version}/${input.campaignId}`,
        );
        url.searchParams.set(
          "fields",
          "id,account_id,status,configured_status",
        );
        url.searchParams.set("access_token", input.token);
        url.searchParams.set("appsecret_proof", proof(input.token));
        signal.throwIfAborted();
        if (nextReadSequence >= Number.MAX_SAFE_INTEGER)
          throw new Error("read_sequence_exhausted");
        const startedSequence = ++nextReadSequence;
        const response = await transport(url, {
          method: "GET",
          cache: "no-store",
          signal,
        });
        if (!response.ok)
          return {
            target: null,
            safeReason: "Meta campaign readback is unavailable.",
          };
        const body: unknown = await response.json();
        if (!body || typeof body !== "object" || Array.isArray(body))
          return {
            target: null,
            safeReason:
              "Meta campaign readback did not verify its exact target.",
          };
        const fields = body as Record<string, unknown>;
        const status = fields.configured_status ?? fields.status;
        if (
          fields.id !== input.campaignId ||
          typeof fields.account_id !== "string" ||
          canonicalAccount(fields.account_id) !==
            canonicalAccount(input.accountId) ||
          (status !== "PAUSED" && status !== "ACTIVE") ||
          (fields.status !== undefined &&
            fields.configured_status !== undefined &&
            fields.status !== fields.configured_status)
        )
          return {
            target: null,
            safeReason:
              "Meta campaign/account or configured status did not match the exact target.",
          };
        const now = Date.now();
        const target: VerifiedMetaStopTarget = Object.freeze({
          accountId: input.accountId,
          campaignId: input.campaignId,
          configuredStatus: status,
          observedAt: new Date(now).toISOString(),
          [targetTag]: true as const,
        });
        verifiedReadFacts.set(
          target,
          Object.freeze({
            accountId: target.accountId,
            campaignId: target.campaignId,
            configuredStatus: target.configuredStatus,
            observedAt: target.observedAt,
            startedSequence,
          }),
        );
        issued.set(target, {
          tokenHash: tokenHash(input.token),
          observedAt: now,
        });
        return { target };
      } catch {
        return {
          target: null,
          safeReason: "The bounded exact Meta campaign read did not complete.",
        };
      }
    },
    async pauseCampaign(input: {
      token: string;
      target: VerifiedMetaStopTarget;
      signal: AbortSignal;
    }): Promise<ProviderStepResult> {
      if (!configured || config.effectsEnabled !== true)
        return {
          state: "rejected",
          safeError:
            "Remote pause effects are unavailable; use the provider console.",
        };
      const issuedTarget = issued.get(input.target);
      if (
        !issuedTarget ||
        issuedTarget.tokenHash !== tokenHash(input.token) ||
        Date.now() - issuedTarget.observedAt > 60_000 ||
        Date.now() < issuedTarget.observedAt
      )
        return {
          state: "rejected",
          safeError:
            "A fresh exact-account/campaign readback is required before pause.",
        };
      // Spend this one observed target on at most one original transport.
      // A lost/ambiguous response never makes this handle retryable.
      issued.delete(input.target);
      try {
        const signal = requestSignal(input.signal);
        signal.throwIfAborted();
        const url = new URL(
          `https://graph.facebook.com/${version}/${input.target.campaignId}`,
        );
        // These are the only provider mutation and authentication fields. No
        // targeting, budget, ACTIVE status, children or arbitrary path is accepted.
        const body = new URLSearchParams({
          status: "PAUSED",
          access_token: input.token,
          appsecret_proof: proof(input.token),
        });
        signal.throwIfAborted();
        const response = await transport(url, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body,
          cache: "no-store",
          signal,
        });
        const result: unknown = await response.json();
        if (
          !response.ok ||
          !result ||
          typeof result !== "object" ||
          Array.isArray(result) ||
          (result as Record<string, unknown>).success !== true
        )
          return {
            state: "unknown",
            safeError:
              "The original pause response was not confirmed; do not repeat the write automatically.",
          };
        // HTTP acknowledgement is original transport evidence, not a configured
        // status observation and not proof that delivery or spending has stopped.
        return { state: "confirmed", providerId: input.target.campaignId };
      } catch {
        return {
          state: "unknown",
          safeError:
            "The original pause transport outcome is unknown; read-only reconciliation is required.",
        };
      }
    },
  };
}
