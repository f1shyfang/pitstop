import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as advertising from "../../src/modules/advertising/infrastructure/schema";
import * as billing from "../../src/modules/billing/infrastructure/schema";
import * as brandMedia from "../../src/modules/brand/infrastructure/media-schema";
import * as brand from "../../src/modules/brand/infrastructure/schema";
import * as creative from "../../src/modules/creative/infrastructure/schema";
import * as identity from "../../src/modules/identity/infrastructure/schema";
import * as intelligence from "../../src/modules/intelligence/infrastructure/schema";
import * as performance from "../../src/modules/performance/infrastructure/schema";
import * as planning from "../../src/modules/planning/infrastructure/schema";
import * as provisioning from "../../src/modules/provisioning/infrastructure/schema";
import * as publishing from "../../src/modules/publishing/infrastructure/schema";
import * as users from "../../src/modules/users/infrastructure/schema";

export const EXPLICIT_SCHEMA_FILES = [
  "src/modules/users/infrastructure/schema.ts",
  "src/modules/identity/infrastructure/schema.ts",
  "src/modules/billing/infrastructure/schema.ts",
  "src/modules/brand/infrastructure/schema.ts",
  "src/modules/brand/infrastructure/media-schema.ts",
  "src/modules/intelligence/infrastructure/schema.ts",
  "src/modules/planning/infrastructure/schema.ts",
  "src/modules/creative/infrastructure/schema.ts",
  "src/modules/publishing/infrastructure/schema.ts",
  "src/modules/advertising/infrastructure/schema.ts",
  "src/modules/performance/infrastructure/schema.ts",
  "src/modules/provisioning/infrastructure/schema.ts",
] as const;

const modules = [
  ["users", users],
  ["identity", identity],
  ["billing", billing],
  ["brand", brand],
  ["brand-media", brandMedia],
  ["intelligence", intelligence],
  ["planning", planning],
  ["creative", creative],
  ["publishing", publishing],
  ["advertising", advertising],
  ["performance", performance],
  ["provisioning", provisioning],
] as const;

export type SchemaInventory = {
  imports: Record<string, unknown>;
  tables: Array<{
    exportName: string;
    schema: string;
    name: string;
    value: PgTable;
  }>;
  enums: Array<{ exportName: string; name: string; values: string[] }>;
};

function isPgTable(value: unknown): value is PgTable {
  if (!value || typeof value !== "object") return false;
  try {
    const config = getTableConfig(value as PgTable);
    return typeof config.name === "string" && Array.isArray(config.columns);
  } catch {
    return false;
  }
}

function enumDescriptor(
  value: unknown,
): { name: string; values: string[] } | null {
  if (typeof value !== "function") return null;
  const candidate = value as { enumName?: unknown; enumValues?: unknown };
  if (
    typeof candidate.enumName === "string" &&
    Array.isArray(candidate.enumValues) &&
    candidate.enumValues.every((item) => typeof item === "string")
  ) {
    return {
      name: candidate.enumName,
      values: [...candidate.enumValues] as string[],
    };
  }
  return null;
}

export function collectSchemaUnion(): SchemaInventory {
  const imports: Record<string, unknown> = {};
  const tablesByIdentity = new Map<string, SchemaInventory["tables"][number]>();
  const enumsByIdentity = new Map<string, SchemaInventory["enums"][number]>();
  const exportOwners = new Map<string, { owner: string; value: unknown }>();

  for (const [owner, schemaModule] of modules) {
    for (const [exportName, value] of Object.entries(schemaModule)) {
      const prior = exportOwners.get(exportName);
      if (prior && prior.value !== value) {
        throw new Error(
          `Schema union export collision '${exportName}': ${prior.owner} and ${owner}`,
        );
      }
      if (prior) continue;
      exportOwners.set(exportName, { owner, value });
      imports[exportName] = value;

      if (isPgTable(value)) {
        const config = getTableConfig(value);
        const schema = config.schema ?? "public";
        const identity = `${schema}.${config.name}`;
        const existing = tablesByIdentity.get(identity);
        if (existing && existing.value !== value) {
          throw new Error(
            `Distinct table objects share qualified identity ${identity}`,
          );
        }
        tablesByIdentity.set(identity, {
          exportName,
          schema,
          name: config.name,
          value,
        });
        continue;
      }

      const enumInfo = enumDescriptor(value);
      if (enumInfo) {
        const identity = `public.${enumInfo.name}`;
        const existing = enumsByIdentity.get(identity);
        if (
          existing &&
          (existing.name !== enumInfo.name ||
            existing.values.join("\0") !== enumInfo.values.join("\0"))
        ) {
          throw new Error(
            `Distinct enum declarations share qualified identity ${identity}`,
          );
        }
        enumsByIdentity.set(identity, { exportName, ...enumInfo });
      }
    }
  }

  return {
    imports,
    tables: [...tablesByIdentity.values()].sort((a, b) =>
      `${a.schema}.${a.name}`.localeCompare(`${b.schema}.${b.name}`),
    ),
    enums: [...enumsByIdentity.values()].sort((a, b) =>
      a.name.localeCompare(b.name),
    ),
  };
}

export function assertExpectedUnion(inventory: SchemaInventory): void {
  if (EXPLICIT_SCHEMA_FILES.length !== 12) {
    throw new Error(
      `Review the schema-file list; found ${EXPLICIT_SCHEMA_FILES.length} explicit files`,
    );
  }
  if (inventory.tables.length !== 158 || inventory.enums.length !== 4) {
    throw new Error(
      `Schema-union checkpoint mismatch: ${inventory.tables.length} tables / ${inventory.enums.length} enums; expected 158 / 4`,
    );
  }
}
