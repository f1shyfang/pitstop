import "server-only";

import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  requireServiceWorkspaceInTransaction,
  type ServiceWorkspaceContext,
} from "@/lib/jobs/service";
import { publishingCredentialVault } from "./schema";

type Binding = Readonly<{
  credentialRef: string;
  provider: "meta" | "youtube";
  purpose: "advertising" | "publishing";
}>;

export type CredentialMetadataReference = Readonly<{
  fingerprint: string;
  revision: number;
  expiresAt: string | null;
  state: "current" | "expired" | "revoked";
}>;

function assertBinding(binding: Binding): void {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      binding.credentialRef,
    ) ||
    !(
      (binding.provider === "meta" && binding.purpose === "advertising") ||
      (binding.provider === "youtube" && binding.purpose === "publishing")
    )
  )
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Credential binding is invalid.",
    );
}

async function inspect(
  tx: AppTx,
  workspaceId: string,
  binding: Binding,
): Promise<CredentialMetadataReference | null> {
  const [row] = await tx
    .select({
      id: publishingCredentialVault.id,
      workspaceId: publishingCredentialVault.workspaceId,
      subjectRef: publishingCredentialVault.subjectRef,
      keyId: publishingCredentialVault.keyId,
      payloadVersion: publishingCredentialVault.payloadVersion,
      revision: publishingCredentialVault.revision,
      expiresAt: publishingCredentialVault.expiresAt,
      revokedAt: publishingCredentialVault.revokedAt,
    })
    .from(publishingCredentialVault)
    .where(
      and(
        eq(publishingCredentialVault.workspaceId, workspaceId),
        eq(publishingCredentialVault.id, binding.credentialRef),
        eq(publishingCredentialVault.provider, binding.provider),
        eq(publishingCredentialVault.purpose, binding.purpose),
      ),
    )
    .limit(1)
    .for("share");
  if (!row) return null;
  const [clock] = await tx.execute(
    sql`select clock_timestamp()::text as observed_at`,
  );
  const now = Date.parse(String(clock?.observed_at));
  if (!Number.isFinite(now))
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "Credential metadata is unavailable.",
    );
  const expiresAt = row.expiresAt?.toISOString() ?? null;
  return Object.freeze({
    fingerprint: createHash("sha256")
      .update(
        JSON.stringify([
          "credential-metadata-v1",
          row.workspaceId,
          row.id,
          binding.provider,
          binding.purpose,
          row.subjectRef,
          row.keyId,
          row.payloadVersion,
          row.revision,
          expiresAt,
          row.revokedAt?.toISOString() ?? null,
        ]),
      )
      .digest("hex"),
    revision: row.revision,
    expiresAt,
    state: row.revokedAt
      ? "revoked"
      : row.expiresAt && row.expiresAt.getTime() <= now
        ? "expired"
        : "current",
  });
}

export async function inspectCredentialMetadataForOwner(input: {
  tx: AppTx;
  actor: Actor;
  workspaceId: string;
  binding: Binding;
}): Promise<CredentialMetadataReference | null> {
  assertBinding(input.binding);
  const context = await requireWorkspaceInTransaction(
    input.tx,
    input.actor,
    input.workspaceId,
    "owner",
  );
  return inspect(input.tx, context.workspaceId, input.binding);
}

export async function inspectCredentialMetadataForMember(input: {
  tx: AppTx;
  actor: Actor;
  workspaceId: string;
  binding: Binding;
}): Promise<CredentialMetadataReference | null> {
  assertBinding(input.binding);
  const context = await requireWorkspaceInTransaction(
    input.tx,
    input.actor,
    input.workspaceId,
    "member",
  );
  return inspect(input.tx, context.workspaceId, input.binding);
}

export async function inspectCredentialMetadataForService(input: {
  tx: AppTx;
  context: ServiceWorkspaceContext;
  binding: Binding;
}): Promise<CredentialMetadataReference | null> {
  assertBinding(input.binding);
  const purpose = input.context?.service?.purpose;
  if (
    purpose !== "performance.jobs.run" &&
    purpose !== "advertising.jobs.run" &&
    purpose !== "publishing.jobs.run"
  )
    throw new IdentityError(
      "FORBIDDEN",
      "Credential metadata service is not allowed.",
    );
  assertServiceCapability(input.context.service, purpose);
  if (
    (purpose === "advertising.jobs.run" &&
      input.binding.purpose !== "advertising") ||
    (purpose === "publishing.jobs.run" &&
      input.binding.purpose !== "publishing")
  )
    throw new IdentityError("FORBIDDEN", "Credential purpose is not allowed.");
  const current = await requireServiceWorkspaceInTransaction(
    input.tx,
    input.context.service,
    input.context,
    "owner",
  );
  if (current.role !== input.context.role)
    throw new IdentityError("FORBIDDEN", "Workspace role changed.");
  return inspect(input.tx, current.workspaceId, input.binding);
}
