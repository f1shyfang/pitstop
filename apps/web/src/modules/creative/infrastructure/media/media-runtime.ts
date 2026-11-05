import { createMediaRecoveryRunner } from "../../application/media-recovery";
import type {
  MediaProbePort,
  MediaQuotaPort,
  PrivateObjectStoragePort,
} from "../../application/media-service";
import {
  type CreativeIdentityPort,
  CreativeUnavailableError,
} from "../../domain/contracts";
import { createMediaHandlers } from "../../presentation/media-handlers";
import type { CreativeSql } from "../postgres-creative-repository";
import { createAppMediaRecoverySql } from "./app-media-recovery-sql";
import { createConfiguredMediaProbe } from "./configured-media-probe";
import {
  createPostgresMediaRecoveryRepository,
  type MediaQuotaTerminalReconciler,
} from "./postgres-media-recovery-repository";
import { createPostgresMediaUploadRepository } from "./postgres-media-repository";
import { createPostgresMediaSetRepository } from "./postgres-media-set-repository";
import { createPostgresPersonaRepository } from "./postgres-persona-repository";
import { createR2PrivateMediaStorageFromEnv } from "./r2-private-storage";

const unavailable = () => {
  throw new CreativeUnavailableError();
};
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
 * finalize, and private access require storage, request quota, decoding and
 * Billing-backed recovery.
 */
export function createCreativeMediaRuntime(
  identity: CreativeIdentityPort,
  sql: CreativeSql,
  dependencies: {
    quotaForRequest?: ((request: Request) => MediaQuotaPort) | null;
    billing?: ReturnType<
      typeof import("@/modules/billing/infrastructure/consumer-runtime").createBillingConsumerRuntime
    >;
    storage?: PrivateObjectStoragePort | null;
    probe?: MediaProbePort | null;
    terminalQuotaReconcile?: MediaQuotaTerminalReconciler;
    logError?: (error: unknown) => void;
  } = {},
) {
  const storage =
    dependencies.storage === undefined
      ? (() => {
          try {
            return createR2PrivateMediaStorageFromEnv();
          } catch {
            return null;
          }
        })()
      : dependencies.storage;
  let probe = dependencies.probe === undefined ? null : dependencies.probe;
  if (dependencies.probe === undefined && !probe) {
    try {
      probe = createConfiguredMediaProbe();
    } catch {
      probe = null;
    }
  }
  const recoveryAvailable = Boolean(
    storage && dependencies.billing && dependencies.terminalQuotaReconcile,
  );
  const available = Boolean(
    recoveryAvailable && dependencies.quotaForRequest && probe,
  );
  const handlers = createMediaHandlers({
    identity,
    quotaForRequest: dependencies.quotaForRequest ?? (() => unavailableQuota),
    mediaAvailable: available,
    storageAvailable: Boolean(storage),
    media: {
      storage: storage ?? unavailableStorage,
      probe: probe ?? unavailableProbe,
    },
    mediaRepository: (tx) => createPostgresMediaUploadRepository(tx),
    setRepository: (tx) => createPostgresMediaSetRepository(tx),
    personaRepository: (tx) => createPostgresPersonaRepository(tx),
    logError: dependencies.logError,
  });
  const recovery =
    storage && dependencies.billing && dependencies.terminalQuotaReconcile
      ? createMediaRecoveryRunner({
          repository: createPostgresMediaRecoveryRepository(
            sql,
            createAppMediaRecoverySql(),
            dependencies.terminalQuotaReconcile,
            dependencies.billing,
          ),
          storage,
          probe,
        })
      : null;
  return Object.assign(handlers, { recovery });
}
