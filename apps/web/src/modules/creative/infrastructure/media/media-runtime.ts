import { CreativeUnavailableError, type CreativeIdentityPort } from "../../domain/contracts";
import type { MediaQuotaPort, MediaProbePort, PrivateObjectStoragePort } from "../../application/media-service";
import { createMediaHandlers } from "../../presentation/media-handlers";
import { createPostgresMediaUploadRepository, type MediaSql } from "./postgres-media-repository";
import { createPostgresMediaSetRepository } from "./postgres-media-set-repository";
import { createPostgresPersonaRepository } from "./postgres-persona-repository";
import { createS3PrivateMediaStorageFromEnv } from "./s3-private-storage";
import { createDecodedMediaProbe } from "./decoded-media-probe";
import type { CreativeSql } from "../postgres-creative-repository";

const unavailable = () => { throw new CreativeUnavailableError("Private media quota and storage are not configured."); };
const unavailableStorage: PrivateObjectStoragePort = {
  uploadKey: unavailable,
  begin: unavailable,
  sealAndReadForVerification: unavailable,
  remove: unavailable,
  issueRead: unavailable,
  putImmutable: unavailable,
  readImmutable: unavailable,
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
  _sql: CreativeSql,
  dependencies: { quota?: MediaQuotaPort | null; storage?: PrivateObjectStoragePort | null; probe?: MediaProbePort | null; logError?: (error: unknown) => void } = {},
) {
  const storage = dependencies.storage ?? createS3PrivateMediaStorageFromEnv();
  const quota = dependencies.quota ?? null;
  const probe = dependencies.probe ?? createDecodedMediaProbe();
  const available = Boolean(storage && quota && probe);
  const mediaSql = (tx: Parameters<typeof createPostgresMediaUploadRepository>[0] extends never ? never : MediaSql) => tx;
  return createMediaHandlers({
    identity,
    mediaAvailable: available,
    media: { storage: storage ?? unavailableStorage, quota: quota ?? unavailableQuota, probe: probe ?? unavailableProbe },
    mediaRepository: (tx) => createPostgresMediaUploadRepository(mediaSql(tx)),
    setRepository: (tx) => createPostgresMediaSetRepository(tx),
    personaRepository: (tx) => createPostgresPersonaRepository(tx),
    logError: dependencies.logError,
  });
}
