import "server-only";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { IdentityError } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import type { KeyringPort } from "@/modules/publishing/application/ports";
import {
  type CommittedInstagramInit,
  type InstagramInitFacts,
  type PreparedInstagramInit,
  readCommittedInstagramInitForCreative,
  readPreparedInstagramInitForCreative,
} from "@/modules/publishing/infrastructure/instagram-publication-authority";
import {
  type InstagramProviderFetchClaims,
  instagramProviderFetchClaimsSchema,
} from "../application/instagram-provider-fetch-contract";
import { loadInstagramDistributionTechnicalFactsInTransaction } from "./instagram-distribution-media";
import {
  INSTAGRAM_FETCH_PATH,
  instagramFetchConfiguration,
} from "./instagram-provider-fetch-configuration";

const pending = new WeakMap<
  object,
  { token: string; digest: string; claims: InstagramProviderFetchClaims }
>();
export type InstagramProviderFetchAuthority = Readonly<{
  kind: "instagram_provider_fetch";
}>;
const authorities = new WeakMap<
  object,
  { claims: InstagramProviderFetchClaims; tokenDigest: string; active: boolean }
>();
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
function denied(): never {
  throw new IdentityError(
    "UNAUTHENTICATED",
    "Original Instagram media authority is unavailable.",
  );
}
function aad(keyId: string) {
  return Buffer.from(
    canonicalJson({
      protocol: "creative-instagram-provider-fetch-token-v1",
      path: INSTAGRAM_FETCH_PATH,
      keyId,
    }),
  );
}
async function key(keyring: KeyringPort, keyId: string) {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(keyId)) denied();
  const value = await keyring.getKey(keyId);
  if (value?.byteLength !== 32) denied();
  return value;
}
function tuple(f: InstagramInitFacts) {
  return {
    workspaceId: f.workspaceId,
    operationId: f.operationId,
    phaseId: f.phaseId,
    jobId: f.jobId,
    jobFence: String(f.jobFence),
    placementId: f.placementId,
    placementRevision: f.placementRevision,
    snapshotDigest: f.snapshotDigest,
    accountId: f.accountId,
    accountRevision: f.accountRevision,
    professionalSubject: f.professionalSubject,
    credentialId: f.credentialId,
    creativeVersionId: f.creativeVersionId,
    mediaId: f.mediaId,
    assetVersion: f.assetVersion,
    objectVersionDigest: hash(f.objectVersion),
    checksumSha256: f.mediaSha256,
    byteSize: f.mediaBytes,
    executionApprovalId: f.executionApprovalId,
    provenanceDigest: f.provenanceDigest,
    policyHash: f.policyHash,
    issuedAtMs: f.issuedAtMs,
    expiresAtMs: f.fetchExpiresAtMs,
  };
}
export async function prepareInstagramProviderFetch(
  tx: AppTx,
  prepared: PreparedInstagramInit,
  keyring: KeyringPort,
) {
  const original = readPreparedInstagramInitForCreative(tx, prepared),
    config = instagramFetchConfiguration();
  if (!config) denied();
  const existing = pending.get(prepared);
  if (existing)
    return Object.freeze({
      tokenDigest: existing.digest,
      expiresAtMs: existing.claims.expiresAtMs,
    });
  const technical = await loadInstagramDistributionTechnicalFactsInTransaction(
    tx,
    original.ownerContext,
    {
      creativeVersionId: original.creativeVersionId,
      assetId: original.mediaId,
      assetVersion: original.assetVersion,
      approvalId: original.executionApprovalId,
    },
  );
  readPreparedInstagramInitForCreative(tx, prepared);
  if (
    technical.mediaId !== original.mediaId ||
    technical.assetVersion !== original.assetVersion ||
    technical.sha256 !== original.mediaSha256 ||
    technical.byteLength !== original.mediaBytes ||
    technical.objectVersionDigest !== hash(original.objectVersion) ||
    technical.executionApprovalId !== original.executionApprovalId ||
    technical.provenanceDigest !== original.provenanceDigest
  )
    denied();
  const claims = Object.freeze(
    instagramProviderFetchClaimsSchema.parse({
      protocol: "creative_instagram_fetch_v1",
      provider: "instagram_reel",
      ...tuple(original),
      technicalReceiptId: technical.receiptId,
      technicalDigest: technical.technicalDigest,
      origin: config.origin,
      fetchPolicyRevision: config.policyRevision,
    }),
  );
  if (claims.issuedAtMs > Date.now() + 1000 || claims.expiresAtMs <= Date.now())
    denied();
  const keyId = process.env.PUBLISHING_KEYRING_ACTIVE_ID ?? "",
    bytes = await key(keyring, keyId),
    nonce = randomBytes(12);
  readPreparedInstagramInitForCreative(tx, prepared);
  const cipher = createCipheriv("aes-256-gcm", bytes, nonce);
  cipher.setAAD(aad(keyId));
  const payload = Buffer.concat([
    cipher.update(canonicalJson(claims), "utf8"),
    cipher.final(),
  ]);
  const token = `ig1.${Buffer.from(keyId).toString("base64url")}.${Buffer.concat([nonce, cipher.getAuthTag(), payload]).toString("base64url")}`,
    digest = hash(token);
  pending.set(prepared, { token, digest, claims });
  return Object.freeze({
    tokenDigest: digest,
    expiresAtMs: claims.expiresAtMs,
  });
}
export function discardInstagramProviderFetch(prepared: PreparedInstagramInit) {
  pending.delete(prepared);
}
export function discloseInstagramProviderFetch(
  receipt: CommittedInstagramInit,
) {
  const committed = readCommittedInstagramInitForCreative(receipt),
    held = pending.get(committed.prepared),
    config = instagramFetchConfiguration();
  if (
    !held ||
    !config ||
    held.digest !== committed.fetchTokenDigest ||
    held.claims.origin !== config.origin ||
    held.claims.fetchPolicyRevision !== config.policyRevision ||
    held.claims.expiresAtMs <= Date.now()
  )
    denied();
  const {
    protocol: _protocol,
    provider: _provider,
    technicalReceiptId: _technicalReceiptId,
    technicalDigest: _technicalDigest,
    origin: _origin,
    fetchPolicyRevision: _policy,
    ...actual
  } = held.claims;
  if (canonicalJson(actual) !== canonicalJson(tuple(committed))) denied();
  pending.delete(committed.prepared);
  return Object.freeze({
    url: `${config.prefix}?t=${encodeURIComponent(held.token)}`,
    expiresAtMs: held.claims.expiresAtMs,
  });
}
export async function authorizeInstagramProviderFetchToken(
  keyring: KeyringPort,
  token: string,
  origin: string,
): Promise<InstagramProviderFetchAuthority> {
  try {
    if (token.length > 8192) denied();
    const [prefix, idSegment, payload, extra] = token.split(".");
    if (
      prefix !== "ig1" ||
      !idSegment ||
      !payload ||
      extra ||
      !/^[A-Za-z0-9_-]+$/.test(payload)
    )
      denied();
    const keyId = Buffer.from(idSegment, "base64url").toString("utf8"),
      data = Buffer.from(payload, "base64url");
    if (
      Buffer.from(keyId).toString("base64url") !== idSegment ||
      data.toString("base64url") !== payload ||
      data.byteLength < 29 ||
      data.byteLength > 6144
    )
      denied();
    const decipher = createDecipheriv(
      "aes-256-gcm",
      await key(keyring, keyId),
      data.subarray(0, 12),
    );
    decipher.setAAD(aad(keyId));
    decipher.setAuthTag(data.subarray(12, 28));
    const claims = Object.freeze(
      instagramProviderFetchClaimsSchema.parse(
        JSON.parse(
          Buffer.concat([
            decipher.update(data.subarray(28)),
            decipher.final(),
          ]).toString("utf8"),
        ),
      ),
    );
    const config = instagramFetchConfiguration();
    if (
      !config ||
      claims.origin !== origin ||
      config.origin !== origin ||
      claims.fetchPolicyRevision !== config.policyRevision ||
      claims.issuedAtMs > Date.now() + 1000 ||
      claims.expiresAtMs <= Date.now()
    )
      denied();
    const handle = Object.freeze({ kind: "instagram_provider_fetch" as const });
    authorities.set(handle, { claims, tokenDigest: hash(token), active: true });
    return handle;
  } catch {
    return denied();
  }
}
export function readInstagramProviderFetchAuthority(
  handle: InstagramProviderFetchAuthority,
) {
  const value = authorities.get(handle);
  if (!value?.active || value.claims.expiresAtMs <= Date.now()) denied();
  return { claims: value.claims, tokenDigest: value.tokenDigest };
}
export function closeInstagramProviderFetchAuthority(
  handle: InstagramProviderFetchAuthority,
) {
  const value = authorities.get(handle);
  if (value) value.active = false;
}
