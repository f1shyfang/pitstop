import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

/** Verify the complete ordered journal against the checked-in native baseline
 * before running any DDL. Keep SQL inside the guarded client and owned schema. */
export async function registeredMigrations() {
  const root = new URL("../../", import.meta.url);
  const { entries } = JSON.parse(
    await readFile(new URL("drizzle/meta/_journal.json", root), "utf8"),
  );
  const { canonicalSql } = JSON.parse(
    await readFile(new URL("drizzle-native-baseline.json", root), "utf8"),
  );
  if (
    !Array.isArray(entries) ||
    !entries.length ||
    entries.length !== canonicalSql.length
  )
    throw new Error("Native migration inventory is incomplete");
  const migrations: Record<string, string> = {};
  for (const [idx, entry] of entries.entries()) {
    const pin = canonicalSql[idx];
    if (
      entry.idx !== idx ||
      entry.tag !== pin.tag ||
      entry.when !== pin.when ||
      !/^\d{4}_[a-z0-9_]+$/.test(entry.tag) ||
      entry.tag in migrations
    )
      throw new Error(
        "Native migration order differs from the checked-in baseline",
      );
    const source = await readFile(
      new URL(`drizzle/${entry.tag}.sql`, root),
      "utf8",
    );
    if (createHash("sha256").update(source).digest("hex") !== pin.sha256)
      throw new Error(`Native migration hash mismatch: ${entry.tag}`);
    migrations[entry.tag] = source.replace(
      /^CREATE EXTENSION IF NOT EXISTS (?:vector|pgcrypto);\s*/gimu,
      "",
    );
  }
  return migrations;
}
