import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

/** Historical embedded fixtures reuse only the actual registered column prefix.
 * This does not install or model cancellation authority, records or triggers. */
export async function applyAdvertisingCancellationColumns(client: {
  exec(query: string): Promise<unknown>;
}) {
  const source = await readFile(
    new URL(
      "../../drizzle/0028_advertising_local_cancellation.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const prefix = source.split(/-->\s*statement-breakpoint/gu).slice(0, 3);
  const targets = [
    "advertising_campaigns",
    "advertising_reviews",
    "advertising_operations",
  ];
  assert.equal(
    prefix.length,
    targets.length,
    "registered cancellation column prefix missing",
  );
  for (const [index, part] of prefix.entries()) {
    const code = part.replace(/^\s*--[^\n]*(?:\n|$)/gmu, "").trim();
    assert(
      new RegExp(`^ALTER TABLE ${targets[index]}\\b`, "u").test(code),
      "registered cancellation column prefix changed target",
    );
    assert(
      /ADD COLUMN intent_generation bigint NOT NULL DEFAULT 1/u.test(code),
      "registered generation backfill changed",
    );
    assert(
      !/CREATE\s+(?:FUNCTION|TRIGGER|TABLE)|EXECUTE\s+FUNCTION/iu.test(code),
      "embedded column fixture must not fabricate stop authority",
    );
    await client.exec(part);
  }
}
