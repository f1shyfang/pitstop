import { CreativeUnavailableError, type CreativeIdentityPort } from "../../domain/contracts";
import type { MediaQuotaPort, MediaProbePort, PrivateObjectStoragePort } from "../../application/media-service";
import { createMediaHandlers } from "../../presentation/media-handlers";
import { createPostgresMediaUploadRepository } from "./postgres-media-repository";
import { createPostgresMediaSetRepository } from "./postgres-media-set-repository";
import { createPostgresPersonaRepository } from "./postgres-persona-repository";
import { createS3PrivateMediaStorageFromEnv } from "./s3-private-storage";
import { createDecodedMediaProbe } from "./decoded-media-probe";
import { createMediaRecoveryRunner } from "../../application/media-recovery";
import { createPostgresMediaRecoveryRepository, type MediaQuotaTerminalReconciler } from "./postgres-media-recovery-repository";
import { createAppMediaRecoverySql } from "./app-media-recovery-sql";
import type { CreativeSql } from "../postgres-creative-repository";

const unavailable = () => { throw new CreativeUnavailableError(); };
const unavailableStorage: PrivateObjectStoragePort = {
  uploadKey: unavailable,
  begin: unavailable,
  sealAndReadForVerification: unavailable,
  remove: unavailable,
  issueRead: unavailable,
  putImmutable: unavailable,
  immutableKey: unavailable,
  readImmutable: unavailable,
  readRange: unavailable,
  readRangeImmutable: unavailable,
  recoverMultipart: unavailable,
};
const unavailableQuota: MediaQuotaPort = {
  reserve: unavailable,
  commit: unavailable,
  release: unavailable,
  lookup: unavailable,
};
const unavailableProbe: MediaProbePort = { inspect: unavailable };

/**
 * Composes the transaction-bound media, set, and persona handlers.
 * CRUD for drafts and sets remains available without object storage. Upload,
 * finalize, and private access return 503 unless both real quota and storage
 * adapters are supplied/configured.
 */
export function createCreativeMediaRuntime(
  identity: CreativeIdentityPort,
  sql: CreativeSql,
  dependencies: { quota?: MediaQuotaPort | null; storage?: PrivateObjectStoragePort | null; probe?: MediaProbePort | null; terminalQuotaReconcile?: MediaQuotaTerminalReconciler; logError?: (error: unknown) => void } = {},
) {
  const storage = dependencies.storage === undefined ? (() => {
    try { return createS3PrivateMediaStorageFromEnv(); } catch { return null; }
  })() : dependencies.storage;
  const quota = dependencies.quota ?? null;
  let probe = dependencies.probe === undefined ? null : dependencies.probe;
  if (dependencies.probe === undefined && !probe) {
    try { probe = createDecodedMediaProbe(); } catch { probe = null; }
  }
  const available = Boolean(storage && quota && probe);
  const handlers = createMediaHandlers({
    identity,
    mediaAvailable: available,
    storageAvailable: Boolean(storage),
    media: { storage: storage ?? unavailableStorage, quota: quota ?? unavailableQuota, probe: probe ?? unavailableProbe },
    mediaRepository: (tx) => createPostgresMediaUploadRepository(tx),
    setRepository: (tx) => createPostgresMediaSetRepository(tx),
    personaRepository: (tx) => createPostgresPersonaRepository(tx),
    logError: dependencies.logError,
  });
  // Terminal committed-byte cleanup is possible without member-only quota lookup: the
  // fenced Billing verifier reconciles the persisted deletion receipt on the supplied AppTx.
  const recovery = storage && probe && (quota || dependencies.terminalQuotaReconcile)
    ? createMediaRecoveryRunner({
        repository: createPostgresMediaRecoveryRepository(
          sql,
          createAppMediaRecoverySql(),
          dependencies.terminalQuotaReconcile,
          { terminalOnly: !quota },
        ),
        ...(quota ? { quota } : {}),
        storage,
        probe,
      })
    : null;
  return Object.assign(handlers, { recovery });
}
