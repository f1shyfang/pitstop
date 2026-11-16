import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

/** Historical embedded fixtures reuse actual registered column prefixes/checks.
 * This does not install or model cancellation/remote-stop records or triggers. */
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
  const remoteSource = await readFile(
    new URL("../../drizzle/0031_advertising_remote_pause.sql", import.meta.url),
    "utf8",
  );
  const remotePrefix = remoteSource
    .split(/-->\s*statement-breakpoint/gu)
    .slice(0, 2);
  assert.equal(
    remotePrefix.length,
    2,
    "registered remote-stop column prefix missing",
  );
  for (const [index, part] of remotePrefix.entries()) {
    const code = part.replace(/^\s*--[^\n]*(?:\n|$)/gmu, "").trim();
    const target =
      index === 0 ? "advertising_campaigns" : "advertising_operation_steps";
    assert(new RegExp(`^ALTER TABLE ${target}\\b`, "u").test(code));
    assert(
      !/CREATE\s+(?:FUNCTION|TRIGGER|TABLE)|EXECUTE\s+FUNCTION|REFERENCES/iu.test(
        code,
      ),
      "embedded column fixture must not fabricate remote-stop authority",
    );
    if (index === 0) {
      assert(
        /ADD COLUMN stop_state varchar\(40\) NOT NULL DEFAULT 'none', ADD COLUMN current_stop_id uuid/u.test(
          code,
        ),
      );
      assert(
        code.includes(
          "ADD CONSTRAINT advertising_campaigns_stop_state_ck CHECK",
        ),
      );
    } else
      assert.equal(
        code,
        "ALTER TABLE advertising_operation_steps ADD COLUMN dispatch_reservation_id uuid;",
      );
    await client.exec(part);
  }
}
