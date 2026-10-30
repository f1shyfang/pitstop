import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import type { AppDb, AppTx } from "@/lib/db";
import {
  assertOutboundBillingRecoveryCapability,
  type OutboundBillingRecoveryCapability,
} from "@/lib/jobs/service";
import { workspaceId } from "@/modules/identity/domain/ids";
import {
  canonicalizeConfiguredBillingInput,
  issueConfiguredActionQuoteInTransaction,
} from "../../../billing/application/consumer-contracts";
import {
  type BillingAuthorizationPort,
  type BillingTransaction,
  createCreditLedger,
} from "../../../billing/application/credit-ledger";
import {
  BillingError,
  type WorkspaceContext,
} from "../../../billing/domain/contracts";
import type {
  BillingPort,
  GenerationQuote,
  Obligation,
  Scope,
} from "../application/ports";
import type { Mode } from "../domain/model";

const OUTBOUND_ACTION = "creative.outbound_generation" as const;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_UNITS = BigInt("9000000000000000");

registerAuditActions("billing", {
  "outbound.reconciled": {
    targetType: "outbound_billing_obligation",
    metadata: {
      outcome: {
        kind: "enum",
        values: ["released", "reversed", "already_closed"],
      },
    },
  },
});

type OutboundTx = AppTx & BillingTransaction;
type Rows = { rows?: unknown[] };
function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : (((value as Rows).rows ?? []) as T[]);
}
function expectedCommandKey(obligationId: string, action: string) {
  return `${obligationId}:${action}`;
}
function parseAmount(value: string): bigint {
  if (!/^[1-9]\d{0,15}$/.test(value))
    throw new BillingError("INVALID_INPUT", "Outbound quote amount is invalid");
  const amount = BigInt(value);
  if (amount > MAX_UNITS)
    throw new BillingError("INVALID_INPUT", "Outbound quote amount is invalid");
  return amount;
}

type ObligationRow = {
  id: string;
  workspace_id: string;
  actor_id: string;
  request_id: string;
  job_id: string;
  reservation_id: string;
  quote_id: string;
  quoted_amount: string;
  policy_version: string;
  action: string;
  state: string;
  disposition: string;
  fence: number;
  published_at: Date | string | null;
  provider_evidence_id: string | null;
};
type OperationRow = {
  id: string;
  account_id: string;
  workspace_id: string;
  actor_id: string;
  action: string;
  units: string;
  state: string;
};

export type OutboundBillingDependencies<Tx extends OutboundTx> = {
  authorization: BillingAuthorizationPort;
  resolveAuthorizedContext(tx: Tx, scope: Scope): Promise<WorkspaceContext>;
  now?: () => Date;
};

type OutboundBillingPort<Tx extends OutboundTx> = BillingPort<Tx> & {
  readQuote(tx: Tx, scope: Scope, token: string): Promise<GenerationQuote>;
};

function quoteToken(
  quoteId: string,
  mode: Mode,
  operation: "whole_set" | "slot",
) {
  const details = Buffer.from(
    JSON.stringify({ v: 1, mode, operation }),
  ).toString("base64url");
  return `${quoteId}.${details}`;
}

function parseQuoteToken(token: string): {
  quoteId: string;
  mode: Mode;
  operation: "whole_set" | "slot";
} {
  if (typeof token !== "string" || token.length > 300)
    throw new BillingError("INVALID_INPUT", "Outbound quote token is invalid");
  const [quoteId, details, extra] = token.split(".");
  if (!quoteId || !details || extra !== undefined || !UUID.test(quoteId))
    throw new BillingError("INVALID_INPUT", "Outbound quote token is invalid");
  try {
    const decoded = Buffer.from(details, "base64url").toString("utf8");
    if (Buffer.from(decoded, "utf8").toString("base64url") !== details)
      throw new Error("Noncanonical token");
    const parsed = JSON.parse(decoded) as {
      v?: unknown;
      mode?: unknown;
      operation?: unknown;
    };
    if (
      parsed.v !== 1 ||
      (parsed.mode !== "connection_request" &&
        parsed.mode !== "existing_connection") ||
      (parsed.operation !== "whole_set" && parsed.operation !== "slot")
    )
      throw new Error("Invalid token details");
    return {
      quoteId,
      mode: parsed.mode,
      operation: parsed.operation,
    };
  } catch {
    throw new BillingError("INVALID_INPUT", "Outbound quote token is invalid");
  }
}

function mapObligation(row: ObligationRow): Obligation {
  return {
    id: row.id,
    generationRequestId: row.request_id,
    workspaceId: row.workspace_id,
    quoteId: row.quote_id,
    reservationId: row.reservation_id,
    quotedAmount: row.quoted_amount,
    policyVersion: row.policy_version,
    publication: row.published_at ? "published" : "unpublished",
    discardReason: row.disposition === "publish" ? null : row.disposition,
    fence: row.fence,
  };
}

export async function loadOutboundBillingObligation(
  tx: OutboundTx,
  workspaceIdValue: string,
  jobId: string,
): Promise<Obligation | null> {
  if (!UUID.test(workspaceIdValue) || !UUID.test(jobId))
    throw new BillingError(
      "INVALID_INPUT",
      "Outbound obligation scope is invalid",
    );
  const row = rows<ObligationRow>(
    await tx.execute(sql`
      select id,workspace_id,actor_id,request_id,job_id,reservation_id,quote_id,
        quoted_amount::text,policy_version,action,state,disposition,fence,published_at,
        provider_evidence_id
      from outbound_billing_obligations
      where workspace_id=${workspaceIdValue} and job_id=${jobId}
      limit 1
    `),
  )[0];
  return row ? mapObligation(row) : null;
}

export function createOutboundBillingPort<Tx extends OutboundTx>(
  dependencies: OutboundBillingDependencies<Tx>,
): OutboundBillingPort<Tx> {
  const now = dependencies.now ?? (() => new Date());
  const ledger = createCreditLedger(
    {
      transaction: async () => {
        throw new Error("Outbound Billing requires the caller-owned AppTx");
      },
    } as never,
    dependencies.authorization,
  );

  async function authorizedContext(tx: Tx, scope: Scope) {
    const context = await dependencies.resolveAuthorizedContext(tx, scope);
    if (
      context.workspaceId !== scope.workspaceId ||
      context.actorId !== scope.actorId
    )
      throw new BillingError(
        "FORBIDDEN",
        "Outbound Billing identity does not match the active workspace member",
      );
    return context;
  }

  async function loadObligation(tx: Tx, obligation: Obligation) {
    if (!UUID.test(obligation.id))
      throw new BillingError("INVALID_INPUT", "Outbound obligation is invalid");
    const row = rows<ObligationRow>(
      await tx.execute(sql`
        select id,workspace_id,actor_id,request_id,job_id,reservation_id,quote_id,
          quoted_amount::text,policy_version,action,state,disposition,fence,published_at,
          provider_evidence_id
        from outbound_billing_obligations
        where id=${obligation.id} and workspace_id=${obligation.workspaceId}
        for update
      `),
    )[0];
    if (
      !row ||
      row.request_id !== obligation.generationRequestId ||
      row.quote_id !== obligation.quoteId ||
      row.reservation_id !== obligation.reservationId ||
      row.quoted_amount !== obligation.quotedAmount ||
      row.policy_version !== obligation.policyVersion ||
      row.fence !== obligation.fence ||
      (row.published_at ? "published" : "unpublished") !==
        obligation.publication ||
      (row.disposition === "publish" ? null : row.disposition) !==
        obligation.discardReason
    )
      throw new BillingError(
        "FORBIDDEN",
        "Outbound obligation does not match persisted Billing scope",
      );
    return row;
  }

  async function loadOperation(tx: Tx, obligation: ObligationRow) {
    const operation = rows<OperationRow>(
      await tx.execute(sql`
        select id,account_id,workspace_id,actor_id,action,units::text,state
        from billing_operations where id=${obligation.reservation_id}
      `),
    )[0];
    if (
      !operation ||
      operation.id !== obligation.reservation_id ||
      operation.workspace_id !== obligation.workspace_id ||
      operation.actor_id !== obligation.actor_id ||
      operation.action !== OUTBOUND_ACTION ||
      operation.units !== obligation.quoted_amount
    )
      throw new BillingError(
        "FORBIDDEN",
        "Outbound reservation does not match its persisted obligation",
      );
    return operation;
  }

  async function beginCommand(
    tx: Tx,
    row: ObligationRow,
    action: "settle" | "release" | "reverse",
    commandKey: string,
  ) {
    if (commandKey !== expectedCommandKey(row.id, action))
      throw new BillingError(
        "FORBIDDEN",
        "Outbound Billing command key is invalid",
      );
    const existing = rows<{ id: string; action_key: string; state: string }>(
      await tx.execute(sql`
        select id,action_key,state from outbound_billing_commands
        where workspace_id=${row.workspace_id} and obligation_id=${row.id}
          and action=${action} for update
      `),
    )[0];
    if (existing) {
      if (existing.action_key !== commandKey || existing.state === "rejected")
        throw new BillingError(
          "IDEMPOTENCY_CONFLICT",
          "Outbound Billing command conflicts",
        );
      if (existing.state === "acknowledged") return false;
      await tx.execute(sql`
        update outbound_billing_commands set state='prepared' where id=${existing.id}
      `);
      return true;
    }
    await tx.execute(sql`
      insert into outbound_billing_commands(id,workspace_id,actor_id,obligation_id,action,action_key,state)
      values(${randomUUID()},${row.workspace_id},${row.actor_id},${row.id},${action},${commandKey},'prepared')
    `);
    return true;
  }

  async function acknowledgeCommand(
    tx: Tx,
    row: ObligationRow,
    action: "settle" | "release" | "reverse",
  ) {
    await tx.execute(sql`
      update outbound_billing_commands set state='acknowledged',acknowledged_at=${now().toISOString()}::timestamptz
      where workspace_id=${row.workspace_id} and obligation_id=${row.id} and action=${action}
    `);
  }

  async function updateObligation(
    tx: Tx,
    row: ObligationRow,
    state: "debited" | "released" | "reversed",
  ) {
    await tx.execute(sql`
      update outbound_billing_obligations set state=${state},cleanup_updated_at=${now().toISOString()}::timestamptz
      where workspace_id=${row.workspace_id} and id=${row.id}
    `);
  }

  function verifiedScope(row: ObligationRow, operation: OperationRow) {
    return {
      accountId: operation.account_id,
      workspaceId: row.workspace_id,
      actorId: row.actor_id,
      action: OUTBOUND_ACTION,
      units: row.quoted_amount,
    };
  }

  async function authorizeObligation(tx: Tx, row: ObligationRow) {
    await authorizedContext(tx, {
      workspaceId: row.workspace_id,
      actorId: row.actor_id,
    });
  }

  async function requireDiscardedJob(tx: Tx, row: ObligationRow) {
    const job = rows<{ state: string; disposition: string | null }>(
      await tx.execute(sql`
        select state,disposition from outbound_jobs
        where workspace_id=${row.workspace_id} and id=${row.job_id}
        for update
      `),
    )[0];
    if (
      !job ||
      row.disposition === "publish" ||
      job.disposition !== row.disposition ||
      !["settling", "failed", "blocked", "cancelled"].includes(job.state)
    )
      throw new BillingError(
        "FORBIDDEN",
        "Outbound work is not persisted as undeliverable",
      );
  }

  async function requireSuccessfulPersistedAttempt(tx: Tx, row: ObligationRow) {
    if (
      !row.provider_evidence_id ||
      row.disposition !== "publish" ||
      row.published_at
    )
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Outbound delivery evidence is unavailable",
        true,
      );
    const proof = rows<{
      id: string;
      job_id: string;
      fence: number;
      state: string;
      provider_evidence: { providerRequestId?: unknown } | null;
      job_state: string;
      job_fence: number;
    }>(
      await tx.execute(sql`
        select a.id,a.job_id,a.fence,a.state,a.provider_evidence,
          j.state as job_state,j.fence as job_fence
        from outbound_attempts a join outbound_jobs j
          on j.workspace_id=a.workspace_id and j.id=a.job_id
        where a.workspace_id=${row.workspace_id} and a.id=${row.provider_evidence_id}
          and a.job_id=${row.job_id}
      `),
    )[0];
    if (
      !proof ||
      proof.state !== "succeeded" ||
      proof.job_state !== "settling" ||
      proof.fence !== row.fence ||
      proof.job_fence !== row.fence ||
      typeof proof.provider_evidence?.providerRequestId !== "string" ||
      proof.provider_evidence.providerRequestId.length === 0
    )
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Outbound persisted delivery evidence is incomplete",
        true,
      );
  }

  return {
    async quote(
      tx: Tx,
      scope: Scope,
      mode: Mode,
      operation: "whole_set" | "slot",
    ): Promise<GenerationQuote> {
      const context = await authorizedContext(tx, scope);
      const issued = await issueConfiguredActionQuoteInTransaction(
        tx,
        dependencies.authorization,
        context,
        { action: OUTBOUND_ACTION, inputs: { mode, operation } },
      );
      return {
        quoteId: issued.quoteId,
        token: quoteToken(issued.quoteId, mode, operation),
        workspaceId: scope.workspaceId,
        mode,
        operation,
        amount: issued.units,
        policyVersion: issued.catalogVersion,
        expiresAt: new Date(issued.expiresAt),
        entitled: true,
      };
    },

    async readQuote(tx: Tx, scope: Scope, token: string) {
      const context = await authorizedContext(tx, scope);
      const parsed = parseQuoteToken(token);
      const quote = rows<{
        workspace_id: string;
        actor_id: string;
        action: string;
        input_hash: string;
        catalog_version: string;
        units: string;
        expires_at: Date | string;
        accepted_operation_id: string | null;
      }>(
        await tx.execute(sql`
          select workspace_id,actor_id,action,input_hash,catalog_version,units::text,
            expires_at,accepted_operation_id
          from billing_quotes where id=${parsed.quoteId}
        `),
      )[0];
      const payload = canonicalizeConfiguredBillingInput({
        mode: parsed.mode,
        operation: parsed.operation,
      });
      const inputHash = createHash("sha256")
        .update(payload, "utf8")
        .digest("hex");
      if (
        !quote ||
        quote.workspace_id !== scope.workspaceId ||
        quote.actor_id !== scope.actorId ||
        quote.action !== OUTBOUND_ACTION ||
        quote.input_hash !== inputHash ||
        quote.accepted_operation_id !== null ||
        new Date(quote.expires_at).getTime() <= now().getTime()
      )
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Outbound quote is expired or unavailable",
          true,
        );
      await dependencies.authorization.assertEntitled(
        tx,
        context,
        OUTBOUND_ACTION,
        quote.catalog_version,
      );
      return {
        quoteId: parsed.quoteId,
        token: quoteToken(parsed.quoteId, parsed.mode, parsed.operation),
        workspaceId: context.workspaceId,
        mode: parsed.mode,
        operation: parsed.operation,
        amount: quote.units,
        policyVersion: quote.catalog_version,
        expiresAt: new Date(quote.expires_at),
        entitled: true,
      };
    },

    async reserve(
      tx: Tx,
      scope: Scope,
      quote: GenerationQuote,
      requestId: string,
      commandKey: string,
    ): Promise<Obligation> {
      if (
        !UUID.test(requestId) ||
        !UUID.test(quote.quoteId) ||
        quote.workspaceId !== scope.workspaceId ||
        !quote.entitled ||
        commandKey !== expectedCommandKey(requestId, "reserve")
      )
        throw new BillingError(
          "INVALID_INPUT",
          "Outbound reservation request is invalid",
        );
      const tokenFields = parseQuoteToken(quote.token);
      if (
        tokenFields.quoteId !== quote.quoteId ||
        tokenFields.mode !== quote.mode ||
        tokenFields.operation !== quote.operation
      )
        throw new BillingError(
          "INVALID_INPUT",
          "Outbound quote does not match its token",
        );
      const context = await authorizedContext(tx, scope);
      const canonicalPayload = canonicalizeConfiguredBillingInput({
        mode: quote.mode,
        operation: quote.operation,
      });
      const existing = rows<ObligationRow>(
        await tx.execute(sql`
          select id,workspace_id,actor_id,request_id,job_id,reservation_id,quote_id,
            quoted_amount::text,policy_version,action,state,disposition,fence,published_at,
            provider_evidence_id
          from outbound_billing_obligations
          where workspace_id=${scope.workspaceId} and request_id=${requestId} for update
        `),
      )[0];
      if (existing) {
        if (
          existing.actor_id !== scope.actorId ||
          existing.quote_id !== quote.quoteId ||
          existing.policy_version !== quote.policyVersion ||
          existing.quoted_amount !== quote.amount ||
          existing.action !== OUTBOUND_ACTION
        )
          throw new BillingError(
            "IDEMPOTENCY_CONFLICT",
            "Outbound request is bound to another Billing obligation",
          );
        await loadOperation(tx, existing);
        return mapObligation(existing);
      }
      if (quote.expiresAt.getTime() <= now().getTime())
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Outbound quote expired before reservation",
          true,
        );
      const quoteRow = rows<{ units: string; catalog_version: string }>(
        await tx.execute(sql`
          select units::text,catalog_version from billing_quotes
          where id=${quote.quoteId} and workspace_id=${scope.workspaceId} and actor_id=${scope.actorId}
            and action=${OUTBOUND_ACTION}
        `),
      )[0];
      if (
        !quoteRow ||
        quoteRow.units !== quote.amount ||
        quoteRow.catalog_version !== quote.policyVersion
      )
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Outbound quote no longer matches approved Billing policy",
          true,
        );
      const reservation = await ledger.reserveInTransaction(tx, context, {
        action: OUTBOUND_ACTION,
        idempotencyKey: requestId,
        canonicalPayload,
        quoteId: quote.quoteId,
        cost: parseAmount(quote.amount),
      });
      if (reservation.state !== "reserved")
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Outbound reservation is not active",
          true,
        );
      const job = rows<{ id: string; fence: number }>(
        await tx.execute(sql`
          select id,fence from outbound_jobs
          where workspace_id=${scope.workspaceId} and request_id=${requestId} and kind='generation'
          order by cycle desc limit 1 for update
        `),
      )[0];
      if (!job)
        throw new BillingError(
          "INVALID_INPUT",
          "Outbound generation job must exist before its reservation",
        );
      const id = requestId;
      await tx.execute(sql`
        insert into outbound_billing_obligations(
          id,workspace_id,actor_id,request_id,job_id,reservation_id,quote_id,quoted_amount,
          policy_version,action,state,disposition,fence,cleanup_updated_at
        ) values(
          ${id},${scope.workspaceId},${scope.actorId},${requestId},${job.id},${reservation.operationId},
          ${quote.quoteId},${quote.amount},${quote.policyVersion},${OUTBOUND_ACTION},'reserved','publish',${job.fence},${now().toISOString()}::timestamptz
        )
      `);
      await tx.execute(sql`
        insert into outbound_billing_commands(id,workspace_id,actor_id,obligation_id,action,action_key,state,acknowledged_at)
        values(${randomUUID()},${scope.workspaceId},${scope.actorId},${id},'reserve',${commandKey},'acknowledged',${now().toISOString()}::timestamptz)
      `);
      return {
        id,
        generationRequestId: requestId,
        workspaceId: scope.workspaceId,
        quoteId: quote.quoteId,
        reservationId: reservation.operationId,
        quotedAmount: quote.amount,
        policyVersion: quote.policyVersion,
        publication: "unpublished",
        discardReason: null,
        fence: job.fence,
      };
    },

    async settle(tx: Tx, obligation: Obligation, commandKey: string) {
      const row = await loadObligation(tx, obligation);
      if (commandKey !== expectedCommandKey(row.id, "settle"))
        throw new BillingError(
          "FORBIDDEN",
          "Outbound Billing command key is invalid",
        );
      await authorizeObligation(tx, row);
      const operation = await loadOperation(tx, row);
      if (operation.state === "captured") {
        await updateObligation(tx, row, "debited");
        return "debited" as const;
      }
      if (operation.state !== "reserved") return "unknown" as const;
      await requireSuccessfulPersistedAttempt(tx, row);
      if (!(await beginCommand(tx, row, "settle", commandKey)))
        return "unknown" as const;
      await ledger.captureVerifiedInTransaction(
        tx,
        row.reservation_id,
        {
          evidenceId: `${row.id}:${row.provider_evidence_id}`,
          authority: "persisted_outbound_attempt",
        },
        verifiedScope(row, operation),
      );
      await acknowledgeCommand(tx, row, "settle");
      await updateObligation(tx, row, "debited");
      return "debited" as const;
    },

    async release(tx: Tx, obligation: Obligation, commandKey: string) {
      const row = await loadObligation(tx, obligation);
      if (commandKey !== expectedCommandKey(row.id, "release"))
        throw new BillingError(
          "FORBIDDEN",
          "Outbound Billing command key is invalid",
        );
      await authorizeObligation(tx, row);
      if (row.published_at || row.disposition === "publish")
        throw new BillingError(
          "FORBIDDEN",
          "Published or publishable outbound work cannot be released",
        );
      await requireDiscardedJob(tx, row);
      const operation = await loadOperation(tx, row);
      if (operation.state === "released") return "released" as const;
      if (operation.state !== "reserved") return "unknown" as const;
      if (!(await beginCommand(tx, row, "release", commandKey)))
        return "released" as const;
      await ledger.releaseVerifiedInTransaction(
        tx,
        row.reservation_id,
        {
          evidenceId: `${row.id}:release`,
          authority: "persisted_outbound_discard",
        },
        verifiedScope(row, operation),
      );
      await acknowledgeCommand(tx, row, "release");
      await updateObligation(tx, row, "released");
      return "released" as const;
    },

    async reverse(tx: Tx, obligation: Obligation, commandKey: string) {
      const row = await loadObligation(tx, obligation);
      if (commandKey !== expectedCommandKey(row.id, "reverse"))
        throw new BillingError(
          "FORBIDDEN",
          "Outbound Billing command key is invalid",
        );
      await authorizeObligation(tx, row);
      if (row.published_at || row.disposition === "publish")
        throw new BillingError(
          "FORBIDDEN",
          "Published or publishable outbound work cannot be reversed",
        );
      await requireDiscardedJob(tx, row);
      const operation = await loadOperation(tx, row);
      if (operation.state === "reversed") return "reversed" as const;
      if (operation.state !== "captured") return "unknown" as const;
      if (!(await beginCommand(tx, row, "reverse", commandKey)))
        return "reversed" as const;
      await ledger.reverseCapturedInTransaction(
        tx,
        row.reservation_id,
        {
          evidenceId: `${row.id}:reverse`,
          authority: "persisted_outbound_discard",
        },
        verifiedScope(row, operation),
      );
      await acknowledgeCommand(tx, row, "reverse");
      await updateObligation(tx, row, "reversed");
      return "reversed" as const;
    },

    async reconcile(tx: Tx, obligation: Obligation, commandKey: string) {
      const row = await loadObligation(tx, obligation);
      await authorizeObligation(tx, row);
      const command = rows<{
        action: string;
        action_key: string;
        state: string;
      }>(
        await tx.execute(sql`
          select action,action_key,state from outbound_billing_commands
          where workspace_id=${row.workspace_id} and obligation_id=${row.id} and action_key=${commandKey}
        `),
      )[0];
      if (
        !command ||
        command.state === "rejected" ||
        !["settle", "release", "reverse"].includes(command.action) ||
        commandKey !== expectedCommandKey(row.id, command.action)
      )
        throw new BillingError(
          "FORBIDDEN",
          "Outbound reconciliation command is unavailable",
        );
      const operation = await loadOperation(tx, row);
      if (operation.state === "reserved") return "reserved" as const;
      if (operation.state === "captured") {
        await updateObligation(tx, row, "debited");
        return "debited" as const;
      }
      if (operation.state === "released") {
        await updateObligation(tx, row, "released");
        return "released" as const;
      }
      if (operation.state === "reversed") {
        await updateObligation(tx, row, "reversed");
        return "reversed" as const;
      }
      return "unknown" as const;
    },
  };
}

type RecoveryDatabase = Pick<AppDb, "transaction">;
export function createExistingOutboundObligationReconciler(
  database: RecoveryDatabase,
  capability: OutboundBillingRecoveryCapability,
  authorization: BillingAuthorizationPort,
  now: () => Date = () => new Date(),
): {
  run(control: {
    maxJobs: 1 | 2;
  }): Promise<{ examined: number; unresolved: number }>;
} {
  const ledger = createCreditLedger(
    {
      transaction: async () => {
        throw new Error("Outbound recovery requires the caller-owned AppTx");
      },
    } as never,
    authorization,
  );
  return {
    async run({ maxJobs }) {
      assertOutboundBillingRecoveryCapability(capability);
      if (maxJobs !== 1 && maxJobs !== 2)
        throw new BillingError(
          "INVALID_INPUT",
          "Outbound recovery batch is invalid",
        );
      return database.transaction(async (rawTx) => {
        const tx = rawTx as OutboundTx;
        const candidates = rows<{ id: string; workspace_id: string }>(
          await tx.execute(sql`
            select ob.id,ob.workspace_id from outbound_billing_obligations ob
            join outbound_jobs j on j.workspace_id=ob.workspace_id and j.id=ob.job_id
            where ob.published_at is null
              and ob.state in ('reserved','settle_unknown','debited')
              and (
                ob.disposition <> 'publish' or
                j.deadline <= ${now().toISOString()}::timestamptz or
                j.state in ('failed','blocked','cancelled') or
                not exists (
                  select 1 from identity_memberships m
                  where m.workspace_id=ob.workspace_id and m.user_id=ob.actor_id
                ) or
                exists (
                  select 1 from outbound_deletion_boundaries d
                  where d.workspace_id=j.workspace_id and
                    ((d.kind='prospect' and d.resource_id=j.prospect_id) or
                     (d.kind='draft' and d.resource_id=j.draft_id))
                )
              )
            order by ob.workspace_id,ob.id limit ${maxJobs}
          `),
        );
        let examined = 0;
        let unresolved = 0;
        for (const candidate of candidates) {
          examined += 1;
          await tx.execute(sql`
            select id from identity_workspaces where id=${candidate.workspace_id} for update
          `);
          const job = rows<{
            state: string;
            disposition: string | null;
            deadline: Date | string;
            prospect_id: string;
            draft_id: string | null;
          }>(
            await tx.execute(sql`
              select state,disposition,deadline,prospect_id,draft_id from outbound_jobs
              where workspace_id=${candidate.workspace_id}
                and id=(select job_id from outbound_billing_obligations where workspace_id=${candidate.workspace_id} and id=${candidate.id})
              for update
            `),
          )[0];
          if (!job) {
            unresolved += 1;
            continue;
          }
          const row = rows<ObligationRow>(
            await tx.execute(sql`
              select id,workspace_id,actor_id,request_id,job_id,reservation_id,quote_id,
                quoted_amount::text,policy_version,action,state,disposition,fence,published_at,
                provider_evidence_id
              from outbound_billing_obligations
              where id=${candidate.id} and workspace_id=${candidate.workspace_id}
                and published_at is null
                and state in ('reserved','settle_unknown','debited')
              for update
            `),
          )[0];
          if (!row) continue;
          const membership = rows<{ active: boolean }>(
            await tx.execute(sql`
              select exists(select 1 from identity_memberships
                where workspace_id=${row.workspace_id} and user_id=${row.actor_id}) as active
            `),
          )[0];
          const deletionBoundary =
            rows<{ found: boolean }>(
              await tx.execute(sql`
              select exists(
                select 1 from outbound_deletion_boundaries d
                where d.workspace_id=${row.workspace_id} and
                  ((d.kind='prospect' and d.resource_id=${job.prospect_id}) or
                   (d.kind='draft' and d.resource_id=${job.draft_id}))
              ) as found
            `),
            )[0]?.found ?? false;
          const disposition = decideRecoveryDisposition({
            obligationDisposition: row.disposition,
            jobDisposition: job.disposition,
            jobState: job.state,
            deadline: new Date(job.deadline),
            activeMember: membership?.active ?? false,
            deleted: deletionBoundary,
            now: now(),
          });
          if (!disposition) {
            unresolved += 1;
            continue;
          }
          await tx.execute(sql`
            update outbound_billing_obligations set disposition=${disposition},cleanup_updated_at=${now().toISOString()}::timestamptz
            where workspace_id=${row.workspace_id} and id=${row.id}
          `);
          if (!["failed", "blocked", "cancelled"].includes(job.state))
            await tx.execute(sql`
              update outbound_jobs set state='settling',disposition=${disposition},
                fence=fence+1,lease_token=null,lease_until=null
              where workspace_id=${row.workspace_id} and id=${row.job_id}
            `);
          else if (job.disposition !== disposition)
            await tx.execute(sql`
              update outbound_jobs set disposition=${disposition},lease_token=null,lease_until=null
              where workspace_id=${row.workspace_id} and id=${row.job_id}
            `);
          const operation = await loadRecoveryOperation(tx, row);
          const scope = {
            accountId: operation.account_id,
            workspaceId: row.workspace_id,
            actorId: row.actor_id,
            action: OUTBOUND_ACTION,
            units: row.quoted_amount,
          };
          if (operation.state === "reserved") {
            const action = "release" as const;
            const at = now();
            const actionKey = expectedCommandKey(row.id, action);
            await recoveryCommand(tx, row, action, actionKey, at);
            await ledger.releaseVerifiedInTransaction(
              tx,
              row.reservation_id,
              {
                evidenceId: `${row.id}:release`,
                authority: "persisted_outbound_discard",
              },
              scope,
            );
            await acknowledgeRecoveryCommand(tx, row, action, now());
            await persistRecoveryState(tx, row, "released", now());
            await finishRecoveryJob(tx, row, job.state, disposition);
            await auditRecovery(tx, row, "released");
          } else if (operation.state === "captured") {
            const action = "reverse" as const;
            const at = now();
            const actionKey = expectedCommandKey(row.id, action);
            await recoveryCommand(tx, row, action, actionKey, at);
            await ledger.reverseCapturedInTransaction(
              tx,
              row.reservation_id,
              {
                evidenceId: `${row.id}:reverse`,
                authority: "persisted_outbound_discard",
              },
              scope,
            );
            await acknowledgeRecoveryCommand(tx, row, action, now());
            await persistRecoveryState(tx, row, "reversed", now());
            await finishRecoveryJob(tx, row, job.state, disposition);
            await auditRecovery(tx, row, "reversed");
          } else if (
            operation.state === "released" ||
            operation.state === "reversed"
          ) {
            await persistRecoveryState(tx, row, operation.state, now());
            await finishRecoveryJob(tx, row, job.state, disposition);
            await auditRecovery(tx, row, "already_closed");
          } else {
            unresolved += 1;
          }
        }
        return { examined, unresolved };
      });
    },
  };
}

async function loadRecoveryOperation(tx: OutboundTx, row: ObligationRow) {
  const operation = rows<OperationRow>(
    await tx.execute(sql`
      select id,account_id,workspace_id,actor_id,action,units::text,state
      from billing_operations where id=${row.reservation_id}
    `),
  )[0];
  if (
    !operation ||
    operation.workspace_id !== row.workspace_id ||
    operation.actor_id !== row.actor_id ||
    operation.action !== OUTBOUND_ACTION ||
    operation.units !== row.quoted_amount
  )
    throw new BillingError(
      "FORBIDDEN",
      "Persisted outbound Billing obligation is unavailable",
    );
  return operation;
}

async function recoveryCommand(
  tx: OutboundTx,
  row: ObligationRow,
  action: "release" | "reverse",
  actionKey: string,
  at: Date,
) {
  const existing = rows<{ id: string; action_key: string; state: string }>(
    await tx.execute(sql`
      select id,action_key,state from outbound_billing_commands
      where workspace_id=${row.workspace_id} and obligation_id=${row.id} and action=${action}
      for update
    `),
  )[0];
  if (existing) {
    if (existing.action_key !== actionKey || existing.state === "rejected")
      throw new BillingError(
        "IDEMPOTENCY_CONFLICT",
        "Outbound recovery command conflicts",
      );
    if (existing.state !== "acknowledged")
      await tx.execute(
        sql`update outbound_billing_commands set state='prepared' where id=${existing.id}`,
      );
    return;
  }
  await tx.execute(sql`
    insert into outbound_billing_commands(id,workspace_id,actor_id,obligation_id,action,action_key,state)
    values(${randomUUID()},${row.workspace_id},${row.actor_id},${row.id},${action},${actionKey},'prepared')
  `);
}

async function acknowledgeRecoveryCommand(
  tx: OutboundTx,
  row: ObligationRow,
  action: "release" | "reverse",
  at: Date,
) {
  await tx.execute(sql`
    update outbound_billing_commands set state='acknowledged',acknowledged_at=${at.toISOString()}::timestamptz
    where workspace_id=${row.workspace_id} and obligation_id=${row.id} and action=${action}
  `);
}

async function persistRecoveryState(
  tx: OutboundTx,
  row: ObligationRow,
  state: "released" | "reversed",
  at: Date,
) {
  await tx.execute(sql`
    update outbound_billing_obligations set state=${state},cleanup_updated_at=${at.toISOString()}::timestamptz
    where workspace_id=${row.workspace_id} and id=${row.id}
  `);
}

function decideRecoveryDisposition(input: {
  obligationDisposition: string;
  jobDisposition: string | null;
  jobState: string;
  deadline: Date;
  activeMember: boolean;
  deleted: boolean;
  now: Date;
}): string | null {
  if (
    input.obligationDisposition !== "publish" &&
    input.jobDisposition === input.obligationDisposition
  )
    return input.obligationDisposition;
  if (input.deleted) return "discard_deleted";
  if (!input.activeMember) return "discard_access_revoked";
  if (input.deadline.getTime() <= input.now.getTime())
    return "discard_deadline_expired";
  if (input.jobState === "failed") return "failed";
  if (input.jobState === "blocked") return "blocked";
  if (input.jobState === "cancelled") return "discard_cancelled";
  return null;
}

async function finishRecoveryJob(
  tx: OutboundTx,
  row: ObligationRow,
  priorState: string,
  disposition: string,
) {
  const state =
    disposition === "blocked"
      ? "blocked"
      : disposition === "failed"
        ? "failed"
        : "cancelled";
  if (["failed", "blocked", "cancelled"].includes(priorState))
    await tx.execute(sql`
      update outbound_jobs set disposition=${disposition},lease_token=null,lease_until=null
      where workspace_id=${row.workspace_id} and id=${row.job_id}
    `);
  else
    await tx.execute(sql`
      update outbound_jobs set state=${state},disposition=${disposition},lease_token=null,lease_until=null
      where workspace_id=${row.workspace_id} and id=${row.job_id}
    `);
}

async function auditRecovery(
  tx: OutboundTx,
  row: ObligationRow,
  outcome: "released" | "reversed" | "already_closed",
) {
  await appendAudit(tx, {
    workspaceId: workspaceId(row.workspace_id),
    actorUserId: null,
    actorKind: "system",
    action: "billing.outbound.reconciled",
    targetType: "outbound_billing_obligation",
    targetId: row.id,
    metadata: { outcome },
  });
}
