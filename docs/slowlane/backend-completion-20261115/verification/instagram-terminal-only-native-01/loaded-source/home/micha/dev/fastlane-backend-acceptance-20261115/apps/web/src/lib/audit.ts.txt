import "server-only";
import type { AppTx } from "@/lib/db";
import { identityAuditEvents } from "@/lib/db/schema";
import type { UserId, WorkspaceId } from "@/modules/identity/domain/ids";

export type AuditDomain =
  | "identity"
  | "brand"
  | "intelligence"
  | "planning"
  | "creative"
  | "publishing"
  | "advertising"
  | "performance"
  | "billing"
  | "provisioning";
const domains = new Set<AuditDomain>([
  "identity",
  "brand",
  "intelligence",
  "planning",
  "creative",
  "publishing",
  "advertising",
  "performance",
  "billing",
  "provisioning",
]);

export type AuditMetadataRule =
  | { kind: "boolean" }
  | { kind: "uuid" }
  | { kind: "integer"; min: number; max: number }
  | { kind: "enum"; values: readonly [string, ...string[]] }
  | { kind: "fields"; values: readonly [string, ...string[]] };

export type AuditActionDefinition = {
  targetType: string;
  metadata: Readonly<Record<string, AuditMetadataRule>>;
};

type RegisteredAction = {
  targetType: string;
  metadata: Readonly<Record<string, AuditMetadataRule>>;
};

const rules = new Map<string, RegisteredAction>();
const identifier = /^[a-z][a-z0-9_]{0,39}$/;
const actionSuffix = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/;
const blockedMetadataKey =
  /(?:email|address|token|secret|password|phone|name|url|text|content|prompt|credential|key)/i;
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const validTargetId = (value: string) =>
  value.length > 0 &&
  value.length <= 120 &&
  ![...value].some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code < 32 || code === 127;
  });

export function registerAuditActions<
  const T extends Readonly<Record<string, AuditActionDefinition>>,
>(domain: AuditDomain, definitions: T): void {
  if (
    !domains.has(domain) ||
    !Object.keys(definitions).length ||
    Object.getPrototypeOf(definitions) !== Object.prototype
  )
    throw new Error("Invalid or duplicate audit action registration");
  for (const [suffix, definition] of Object.entries(definitions)) {
    if (
      !actionSuffix.test(suffix) ||
      !identifier.test(definition.targetType) ||
      !definition.metadata ||
      typeof definition.metadata !== "object" ||
      Array.isArray(definition.metadata) ||
      Object.getPrototypeOf(definition.metadata) !== Object.prototype
    ) {
      throw new Error("Invalid or duplicate audit action registration");
    }
    for (const [key, rule] of Object.entries(definition.metadata)) {
      if (!identifier.test(key) || blockedMetadataKey.test(key))
        throw new Error("Unsafe audit metadata registration");
      if (
        (rule.kind === "enum" || rule.kind === "fields") &&
        (rule.values.length === 0 ||
          rule.values.length > 32 ||
          rule.values.some(
            (value) => value.length > 40 || !identifier.test(value),
          ))
      ) {
        throw new Error("Invalid audit metadata values");
      }
      if (
        rule.kind === "integer" &&
        (!Number.isSafeInteger(rule.min) ||
          !Number.isSafeInteger(rule.max) ||
          rule.min > rule.max)
      )
        throw new Error("Invalid audit metadata values");
      if (
        rule.kind !== "boolean" &&
        rule.kind !== "uuid" &&
        rule.kind !== "integer" &&
        rule.kind !== "enum" &&
        rule.kind !== "fields"
      )
        throw new Error("Invalid audit metadata values");
    }
    const metadata: Record<string, AuditMetadataRule> = {};
    for (const [key, rule] of Object.entries(definition.metadata)) {
      metadata[key] =
        rule.kind === "boolean" || rule.kind === "uuid"
          ? Object.freeze({ kind: rule.kind })
          : rule.kind === "integer"
            ? Object.freeze({ kind: "integer", min: rule.min, max: rule.max })
            : Object.freeze({
                kind: rule.kind,
                values: Object.freeze([...rule.values]) as readonly [
                  string,
                  ...string[],
                ],
              });
    }
    const action = {
      targetType: definition.targetType,
      metadata: Object.freeze(metadata),
    };
    const actionName = `${domain}.${suffix}`;
    const previous = rules.get(actionName);
    if (previous) {
      if (JSON.stringify(previous) !== JSON.stringify(action))
        throw new Error("Conflicting audit action registration");
    } else {
      rules.set(actionName, action);
    }
  }
}

registerAuditActions("identity", {
  "workspace.created": { targetType: "workspace", metadata: {} },
  "workspace.pilot_enrolled": { targetType: "workspace", metadata: {} },
  "workspace.pilot_competitor_recovered": {
    targetType: "workspace",
    metadata: {},
  },
  "workspace.renamed": {
    targetType: "workspace",
    metadata: { fields: { kind: "fields", values: ["name"] } },
  },
  "invitation.created": {
    targetType: "invitation",
    metadata: {
      outcome: { kind: "enum", values: ["created"] },
    },
  },
  "invitation.revoked": { targetType: "invitation", metadata: {} },
  "invitation.accepted": { targetType: "invitation", metadata: {} },
  "invitation.delivery": {
    targetType: "invitation",
    metadata: {
      outcome: {
        kind: "enum",
        values: [
          "queued",
          "accepted",
          "failed",
          "unknown",
          "cancelled",
          "unavailable",
        ],
      },
    },
  },
  "member.removed": { targetType: "member", metadata: {} },
  "member.left": { targetType: "member", metadata: {} },
  "ownership.transferred": { targetType: "workspace", metadata: {} },
  "preferences.updated": {
    targetType: "preferences",
    metadata: {
      workspace: { kind: "boolean" },
      personal: { kind: "boolean" },
    },
  },
});

export type AuditInput = {
  workspaceId: WorkspaceId;
  actorUserId: UserId | null;
  actorKind: "user" | "system";
  action: string;
  targetType: string;
  targetId: string;
  metadata: Record<string, unknown>;
};

function validateMetadata(
  metadata: Record<string, unknown>,
  rules: Readonly<Record<string, AuditMetadataRule>>,
): boolean {
  if (
    !metadata ||
    typeof metadata !== "object" ||
    Array.isArray(metadata) ||
    Object.getPrototypeOf(metadata) !== Object.prototype
  )
    return false;
  const keys = Object.keys(metadata);
  if (
    keys.length !== Object.keys(rules).length ||
    keys.some((key) => !Object.hasOwn(rules, key))
  )
    return false;
  return keys.every((key) => {
    const value = metadata[key];
    const rule = rules[key];
    if (rule.kind === "boolean") return typeof value === "boolean";
    if (rule.kind === "uuid")
      return typeof value === "string" && uuid.test(value);
    if (rule.kind === "integer")
      return (
        typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value >= rule.min &&
        value <= rule.max
      );
    if (rule.kind === "enum")
      return typeof value === "string" && rule.values.includes(value);
    return (
      Array.isArray(value) &&
      value.length <= rule.values.length &&
      value.every(
        (item, index) =>
          typeof item === "string" &&
          rule.values.includes(item) &&
          value.indexOf(item) === index,
      )
    );
  });
}

export async function appendAuditReturningId(
  tx: AppTx,
  event: AuditInput,
): Promise<string> {
  const definition = rules.get(event.action);
  if (
    !definition ||
    event.targetType !== definition.targetType ||
    (event.actorKind === "system") !== (event.actorUserId === null) ||
    !uuid.test(event.workspaceId) ||
    (event.actorUserId !== null && !uuid.test(event.actorUserId)) ||
    !validTargetId(event.targetId) ||
    !validateMetadata(event.metadata, definition.metadata)
  ) {
    throw new Error("Invalid audit event");
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(event.metadata);
  } catch {
    throw new Error("Invalid audit event");
  }
  if (
    typeof serialized !== "string" ||
    Buffer.byteLength(serialized, "utf8") > 2048
  )
    throw new Error("Invalid audit event");
  const [inserted] = await tx
    .insert(identityAuditEvents)
    .values({
      workspaceId: event.workspaceId,
      actorUserId: event.actorUserId,
      actorKind: event.actorKind,
      action: event.action,
      targetType: event.targetType,
      targetId: event.targetId,
      metadata: event.metadata,
    })
    .returning({ id: identityAuditEvents.id });
  if (!inserted) throw new Error("Invalid audit event");
  return inserted.id;
}

export async function appendAudit(tx: AppTx, event: AuditInput): Promise<void> {
  await appendAuditReturningId(tx, event);
}
