import "server-only";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type { PilotConnectionBinding } from "@/modules/billing/application/pilot-publishing-connection-contract";
import type { CandidateMetadata } from "../application/oauth-candidates";
import { oauthCandidateMetadataSchema } from "../application/oauth-candidates";
import { PublishingError } from "../domain/errors";

export type PilotFlow = {
  id: string;
  workspaceId: string;
  actorId: string;
  provider: "tiktok" | "instagram" | "youtube" | "linkedin";
  stateHash: string;
  status: string;
  revision: string;
  expiresAt: string;
  mode: "connect" | "refresh" | "restore";
  connectionId: string;
  operationId: string;
  grantId: string;
  allocationId: string;
  generation: string;
  reservationId: string | null;
  policyHash: string;
  intentHash: string;
  sessionHash: string;
  sessionKeyId: string;
  requestKey: string;
  requestDigest: string;
  accountRevisionAtStart: string | null;
  startResponse: Buffer;
  startResponseKeyId: string;
  exchangeRevision: string | null;
  exchangeFence: string | null;
  exchangeExpiresAt: string | null;
  discoveryHash: string | null;
  terminalResultId: string | null;
  candidates: CandidateMetadata[];
};
export type PilotAccount = {
  id: string;
  provider: PilotFlow["provider"];
  providerSubject: string;
  revision: string;
  displayName: string;
  handle: string | null;
  status: string;
  credentialId: string | null;
};
const flowSelect = sql`
  SELECT f.*,f.revision::text AS row_revision,f.pilot_generation::text AS allocation_generation,
    f.pilot_account_revision_at_start::text AS account_revision_at_start,
    f.pilot_exchange_revision::text AS exchange_revision,
    coalesce(r.intent_hash,encode(digest('opening:'||g.opening_header_id::text||':'||g.opening_entry_ordinal::text,'sha256'),'hex')) AS original_intent_hash
    FROM publishing_connections_oauth f
    LEFT JOIN billing_pilot_allocation_generations g
      ON g.allocation_id=f.pilot_allocation_id AND g.generation=f.pilot_generation
    LEFT JOIN billing_pilot_reservations r ON r.id=g.reservation_id
`;
function iso(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime()))
    throw new PublishingError("CONFLICT", "OAuth timestamp is invalid.");
  return date.toISOString();
}
function flow(row: Record<string, unknown> | undefined): PilotFlow | null {
  if (!row) return null;
  if (row.pilot_protocol !== "pilot_publishing_connection_v1")
    throw new PublishingError(
      "PROVIDER_UNAVAILABLE",
      "This historical OAuth flow remains on its original accounting protocol.",
    );
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    actorId: String(row.actor_user_id),
    provider: row.provider as PilotFlow["provider"],
    stateHash: String(row.state_hash),
    status: String(row.status),
    revision: String(row.row_revision),
    expiresAt: iso(row.expires_at),
    mode: row.pilot_mode as PilotFlow["mode"],
    connectionId: String(row.reservation_key),
    operationId: String(row.pilot_operation_id),
    grantId: String(row.pilot_grant_id),
    allocationId: String(row.pilot_allocation_id),
    generation: String(row.allocation_generation),
    reservationId:
      row.pilot_reservation_id === null
        ? null
        : String(row.pilot_reservation_id),
    policyHash: String(row.pilot_policy_hash),
    intentHash: String(row.original_intent_hash),
    sessionHash: String(row.pilot_session_hash),
    sessionKeyId: String(row.pilot_session_key_id),
    requestKey: String(row.pilot_request_key),
    requestDigest: String(row.pilot_request_digest),
    accountRevisionAtStart:
      row.account_revision_at_start === null
        ? null
        : String(row.account_revision_at_start),
    startResponse: Buffer.from(row.pilot_start_response as Uint8Array),
    startResponseKeyId: String(row.pilot_start_response_key_id),
    exchangeRevision:
      row.exchange_revision === null ? null : String(row.exchange_revision),
    exchangeFence:
      row.pilot_exchange_fence === null
        ? null
        : String(row.pilot_exchange_fence),
    exchangeExpiresAt:
      row.pilot_exchange_expires_at === null
        ? null
        : iso(row.pilot_exchange_expires_at),
    discoveryHash:
      row.pilot_discovery_hash === null
        ? null
        : String(row.pilot_discovery_hash),
    terminalResultId:
      row.pilot_terminal_result_id === null
        ? null
        : String(row.pilot_terminal_result_id),
    candidates: oauthCandidateMetadataSchema.parse(
      row.candidate_metadata ?? [],
    ),
  };
}
export function bindingFromPilotFlow(
  current: PilotFlow,
): PilotConnectionBinding {
  return {
    protocol: "pilot_publishing_connection_v1",
    workspaceId: current.workspaceId,
    originalActorId: current.actorId,
    operationId: current.operationId,
    flowId: current.id,
    connectionId: current.connectionId,
    grantId: current.grantId,
    allocationId: current.allocationId,
    generation: current.generation,
    reservationId: current.reservationId,
    mode: current.mode,
    accountRevisionAtStart: current.accountRevisionAtStart,
    policyHash: current.policyHash,
    intentHash: current.intentHash,
    requestDigest: current.requestDigest,
  };
}

export class PilotOAuthRepository {
  constructor(
    readonly tx: AppTx,
    readonly workspaceId: string,
  ) {}
  async flow(id: string) {
    const result = await this.tx.execute(
      sql`${flowSelect} WHERE f.workspace_id=${this.workspaceId}::uuid AND f.id=${id}::uuid`,
    );
    return flow(result[0]);
  }
  async flowByRequest(actorId: string, requestKey: string) {
    const result = await this.tx.execute(
      sql`${flowSelect} WHERE f.workspace_id=${this.workspaceId}::uuid AND f.actor_user_id=${actorId}::uuid AND f.pilot_request_key=${requestKey}`,
    );
    return flow(result[0]);
  }
  async dispatchBindingIsActive(current: PilotFlow) {
    const [row] = await this.tx.execute(
      sql`SELECT a.id FROM billing_pilot_grants g JOIN billing_pilot_resource_allocations a ON a.grant_id=g.id AND a.workspace_id=g.workspace_id JOIN billing_pilot_allocation_generations generation ON generation.allocation_id=a.id AND generation.generation=a.current_generation WHERE g.id=${current.grantId}::uuid AND g.workspace_id=${this.workspaceId}::uuid AND g.state='active' AND a.id=${current.allocationId}::uuid AND a.resource_id=${current.connectionId}::uuid AND a.current_generation=${current.generation}::bigint AND generation.state=${current.mode === "refresh" ? "used" : "held"}`,
    );
    return Boolean(row);
  }
  async account(id: string): Promise<PilotAccount | null> {
    const [row] = await this.tx.execute(
      sql`SELECT id,provider,provider_subject,revision::text,display_name,handle,status,credential_id FROM publishing_accounts WHERE workspace_id=${this.workspaceId}::uuid AND id=${id}::uuid FOR UPDATE`,
    );
    return row
      ? {
          id: String(row.id),
          provider: row.provider as PilotFlow["provider"],
          providerSubject: String(row.provider_subject),
          revision: String(row.revision),
          displayName: String(row.display_name),
          handle: row.handle === null ? null : String(row.handle),
          status: String(row.status),
          credentialId:
            row.credential_id === null ? null : String(row.credential_id),
        }
      : null;
  }
  async accountForSubject(provider: string, subject: string) {
    const [row] = await this.tx.execute(
      sql`SELECT id FROM publishing_accounts WHERE workspace_id=${this.workspaceId}::uuid AND provider=${provider} AND provider_subject=${subject}`,
    );
    return row ? String(row.id) : null;
  }
  async insertFlow(input: {
    binding: PilotConnectionBinding;
    provider: PilotFlow["provider"];
    stateHash: string;
    expiresAt: string;
    sessionHash: string;
    sessionKeyId: string;
    requestKey: string;
    encryptedResponse: Buffer;
    responseKeyId: string;
  }) {
    const b = input.binding;
    await this.tx.execute(sql`INSERT INTO publishing_connections_oauth(id,workspace_id,actor_user_id,provider,state_hash,status,reservation_key,expires_at,pilot_protocol,pilot_mode,pilot_operation_id,pilot_grant_id,pilot_allocation_id,pilot_generation,pilot_reservation_id,pilot_policy_hash,pilot_session_hash,pilot_session_key_id,pilot_account_revision_at_start,pilot_request_key,pilot_request_digest,pilot_start_response,pilot_start_response_key_id)
      VALUES(${b.flowId}::uuid,${this.workspaceId}::uuid,${b.originalActorId}::uuid,${input.provider},${input.stateHash},'pending',${b.connectionId}::uuid,${input.expiresAt}::timestamptz,${b.protocol},${b.mode},${b.operationId}::uuid,${b.grantId}::uuid,${b.allocationId}::uuid,${b.generation}::bigint,${b.reservationId}::uuid,${b.policyHash},${input.sessionHash},${input.sessionKeyId},${b.accountRevisionAtStart}::bigint,${input.requestKey},${b.requestDigest},${input.encryptedResponse},${input.responseKeyId})`);
  }
  async claim(current: PilotFlow, fence: string, leaseUntil: string) {
    const rows = await this.tx.execute(
      sql`UPDATE publishing_connections_oauth SET status='exchanging',revision=revision+1,pilot_exchange_revision=revision+1,pilot_exchange_fence=${fence}::uuid,pilot_exchange_expires_at=${leaseUntil}::timestamptz,lease_until=${leaseUntil}::timestamptz WHERE workspace_id=${this.workspaceId}::uuid AND id=${current.id}::uuid AND revision=${current.revision}::bigint AND status='pending' AND expires_at>clock_timestamp() RETURNING id`,
    );
    if (rows.length !== 1)
      throw new PublishingError(
        "CONFLICT",
        "OAuth state was claimed, changed or expired. Do not retry this code.",
      );
    const claimed = await this.flow(current.id);
    if (!claimed)
      throw new PublishingError("CONFLICT", "OAuth claim disappeared.");
    return claimed;
  }
  async saveCandidates(
    current: PilotFlow,
    metadata: CandidateMetadata[],
    observedHash: string,
  ) {
    const rows = await this.tx.execute(
      sql`UPDATE publishing_connections_oauth SET status='selecting',revision=revision+1,lease_until=NULL,candidate_metadata=${JSON.stringify(metadata)}::jsonb,pilot_discovery_hash=${observedHash} WHERE workspace_id=${this.workspaceId}::uuid AND id=${current.id}::uuid AND revision=${current.revision}::bigint AND status='exchanging' AND pilot_exchange_fence=${current.exchangeFence}::uuid RETURNING id`,
    );
    if (rows.length !== 1)
      throw new PublishingError(
        "CONFLICT",
        "The original OAuth outcome no longer has its current claim.",
      );
    const saved = await this.flow(current.id);
    if (!saved)
      throw new PublishingError("CONFLICT", "OAuth outcome disappeared.");
    return saved;
  }
  async markUnknown(current: PilotFlow) {
    await this.tx.execute(
      sql`UPDATE publishing_connections_oauth SET status='exchange_unknown',revision=revision+1,lease_until=NULL WHERE workspace_id=${this.workspaceId}::uuid AND id=${current.id}::uuid AND revision=${current.revision}::bigint AND status='exchanging' AND pilot_exchange_fence=${current.exchangeFence}::uuid`,
    );
  }
  async completeFlow(
    current: PilotFlow,
    resultId: string,
    status: "complete" | "abandoned",
    observedHash: string | null,
  ) {
    const rows = await this.tx.execute(
      sql`UPDATE publishing_connections_oauth SET status=${status},revision=revision+1,lease_until=NULL,pilot_terminal_result_id=${resultId}::uuid,pilot_discovery_hash=coalesce(pilot_discovery_hash,${observedHash}) WHERE workspace_id=${this.workspaceId}::uuid AND id=${current.id}::uuid AND revision=${current.revision}::bigint RETURNING id`,
    );
    if (rows.length !== 1)
      throw new PublishingError(
        "CONFLICT",
        "OAuth completion changed. Reload its persisted state.",
      );
  }
  async writeAccount(input: {
    id: string;
    provider: PilotFlow["provider"];
    subject: string;
    displayName: string;
    handle: string | null;
    scopes: readonly string[];
    capabilities: Readonly<Record<string, boolean>>;
    credentialId: string;
    previousRevision: string | null;
  }) {
    if (input.previousRevision === null) {
      await this.tx.execute(
        sql`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,handle,status,granted_scopes,mode_capabilities,credential_id) VALUES(${input.id}::uuid,${this.workspaceId}::uuid,${input.provider},${input.subject},${input.displayName},${input.handle},'connected',ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(input.scopes)}::jsonb)),${JSON.stringify(input.capabilities)}::jsonb,${input.credentialId}::uuid)`,
      );
    } else {
      const rows = await this.tx.execute(
        sql`UPDATE publishing_accounts SET revision=revision+1,display_name=${input.displayName},handle=${input.handle},status='connected',granted_scopes=ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(input.scopes)}::jsonb)),mode_capabilities=${JSON.stringify(input.capabilities)}::jsonb,credential_id=${input.credentialId}::uuid,updated_at=clock_timestamp() WHERE workspace_id=${this.workspaceId}::uuid AND id=${input.id}::uuid AND provider=${input.provider} AND provider_subject=${input.subject} AND revision=${input.previousRevision}::bigint RETURNING id`,
      );
      if (rows.length !== 1)
        throw new PublishingError(
          "CONFLICT",
          "The selected account changed during reconnect.",
        );
    }
  }
  async disableAccount(current: PilotAccount) {
    const rows = await this.tx.execute(
      sql`UPDATE publishing_accounts SET status='disabled',revision=revision+1,updated_at=clock_timestamp() WHERE workspace_id=${this.workspaceId}::uuid AND id=${current.id}::uuid AND revision=${current.revision}::bigint RETURNING id`,
    );
    if (rows.length !== 1)
      throw new PublishingError(
        "CONFLICT",
        "The account changed during disconnect.",
      );
  }
  async revokeCredential(
    provider: string,
    subjectRef: string,
    credentialId: string,
  ) {
    return this.tx.execute(
      sql`UPDATE publishing_credential_vault SET revoked_at=clock_timestamp(),revision=revision+1,updated_at=clock_timestamp() WHERE workspace_id=${this.workspaceId}::uuid AND id=${credentialId}::uuid AND provider=${provider} AND purpose='publishing' AND subject_ref=${subjectRef} AND revoked_at IS NULL RETURNING id`,
    );
  }
  async resultById(id: string) {
    const [row] = await this.tx.execute(
      sql`SELECT * FROM publishing_pilot_connection_results WHERE workspace_id=${this.workspaceId}::uuid AND id=${id}::uuid`,
    );
    return row ?? null;
  }
  async disconnectReplay(actorId: string, requestKey: string) {
    const [row] = await this.tx.execute(
      sql`SELECT * FROM publishing_pilot_connection_results WHERE workspace_id=${this.workspaceId}::uuid AND actor_id=${actorId}::uuid AND request_key=${requestKey} AND kind='disconnect'`,
    );
    return row ?? null;
  }
  async insertResult(values: Record<string, unknown>) {
    const [row] = await this.tx.execute(
      sql`SELECT publishing_pilot_result_hash(jsonb_populate_record(NULL::publishing_pilot_connection_results,${JSON.stringify(values)}::jsonb)) AS hash`,
    );
    const complete = {
      ...values,
      result_hash: String(row.hash),
      created_at: new Date().toISOString(),
    };
    await this.tx.execute(
      sql`INSERT INTO publishing_pilot_connection_results SELECT (jsonb_populate_record(NULL::publishing_pilot_connection_results,${JSON.stringify(complete)}::jsonb)).*`,
    );
    return complete;
  }
}
