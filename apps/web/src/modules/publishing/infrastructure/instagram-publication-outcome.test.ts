import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  writeInstagramPostOutcomeInTransaction,
  writeInstagramPublicReceiptInTransaction,
} from "./instagram-publication-outcome";
import type {
  InstagramPostOperation,
  InstagramPostPhase,
} from "./instagram-publication-types";
import { writePostOutcomeInTransaction } from "./pilot-publication-outcome";

beforeEach(() => {
  vi.stubEnv("INTERNAL_JOB_TOKEN", `owned-v3-negative-${randomUUID()}`);
  vi.stubEnv("INTERNAL_JOB_SCOPES", "publishing.jobs.run,performance.jobs.run");
});
afterEach(() => vi.unstubAllEnvs());
function original(): InstagramPostOperation {
  return {
    id: randomUUID(),
    protocol: "pilot_publishing_post_v3",
    provider: "instagram",
    workspace_id: randomUUID(),
    placement_id: randomUUID(),
    placement_revision: 1,
    job_id: randomUUID(),
    initiator_user_id: randomUUID(),
    account_id: randomUUID(),
    account_revision: "1",
    provider_subject: "17840000000000001",
    credential_id: randomUUID(),
    snapshot_digest: "a".repeat(64),
    reservation_id: randomUUID(),
    grant_id: randomUUID(),
    intent_hash: "b".repeat(64),
    policy_hash: "c".repeat(64),
    version: "2",
    state: "dispatched",
    next_offset: 0,
    current_phase_id: null,
    final_outcome_id: null,
    remote_id: "123456789",
    provider_operation_id: "987654321",
    instagram_review_id: randomUUID(),
    instagram_container_outcome_id: randomUUID(),
    instagram_media_outcome_id: randomUUID(),
    sealed_session: null,
    session_key_id: null,
    observer_user_id: null,
  };
}
const phase = (kind: InstagramPostPhase["kind"]): InstagramPostPhase => ({
  id: randomUUID(),
  kind,
  fence: 1,
  requestDigest: "d".repeat(64),
});
function forbiddenSql() {
  const execute = vi.fn(() => {
    throw new Error("unexpected_sql_before_private_proof");
  });
  return { execute, tx: { execute } as unknown as AppTx };
}
it.each([
  "deadline_before_dispatch",
  "local_precondition_before_dispatch",
] as const)(
  "rejects asserted %s nonsubmission before SQL despite genuine Publishing purpose",
  async (reason) => {
    const { tx, execute } = forbiddenSql(),
      cap = serviceCapabilityForCli("publishing.jobs.run");
    await expect(
      writeInstagramPostOutcomeInTransaction(
        tx,
        cap,
        original(),
        phase("initialize"),
        { kind: "nonsubmitted", reason },
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(execute).not.toHaveBeenCalled();
  },
);
it("rejects a structural dispatch observation and ordinary asserted public result before SQL", async () => {
  const { tx, execute } = forbiddenSql(),
    cap = serviceCapabilityForCli("publishing.jobs.run"),
    operation = original(),
    source = phase("verify");
  await expect(
    writeInstagramPostOutcomeInTransaction(tx, cap, operation, source, {
      kind: "instagram_dispatch_observation",
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  const receiptId = randomUUID();
  await expect(
    writePostOutcomeInTransaction(tx, cap, operation, source, {
      kind: "public",
      remoteId: "123456789",
      evidenceHash: "e".repeat(64),
      publicReceiptId: receiptId,
      providerReceipt: { protocol: "instagram_public_v1", receiptId },
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(execute).not.toHaveBeenCalled();
});
it("rejects an asserted public observation before SQL or audit insertion", async () => {
  const { tx, execute } = forbiddenSql();
  await expect(
    writeInstagramPublicReceiptInTransaction(
      tx,
      serviceCapabilityForCli("publishing.jobs.run"),
      original(),
      phase("verify"),
      { kind: "instagram_public_observation" },
    ),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(execute).not.toHaveBeenCalled();
});
it("checks actual purpose before touching caller operation properties", async () => {
  const { tx, execute } = forbiddenSql(),
    reads = vi.fn();
  const operation = original();
  Object.defineProperty(operation, "protocol", {
    get() {
      reads();
      throw new Error("operation_must_not_be_read");
    },
  });
  await expect(
    writeInstagramPostOutcomeInTransaction(
      tx,
      serviceCapabilityForCli("performance.jobs.run"),
      operation,
      phase("initialize"),
      { kind: "nonsubmitted", reason: "deadline_before_dispatch" },
    ),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(reads).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
});

it.each([0, "0"])(
  "accepts only an actual zero offset representation %j without weakening private observation proof",
  async (nextOffset) => {
    const { tx, execute } = forbiddenSql(),
      operation = original();
    Object.defineProperty(operation, "next_offset", { value: nextOffset });
    await expect(
      writeInstagramPostOutcomeInTransaction(
        tx,
        serviceCapabilityForCli("publishing.jobs.run"),
        operation,
        phase("initialize"),
        { kind: "instagram_dispatch_observation" },
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(execute).not.toHaveBeenCalled();
  },
);
it.each([1, -1, "1", "00", "0.0", null, undefined])(
  "rejects an invalid original offset %j before SQL or private observation use",
  async (nextOffset) => {
    const { tx, execute } = forbiddenSql(),
      operation = original();
    Object.defineProperty(operation, "next_offset", { value: nextOffset });
    await expect(
      writeInstagramPostOutcomeInTransaction(
        tx,
        serviceCapabilityForCli("publishing.jobs.run"),
        operation,
        phase("initialize"),
        { kind: "instagram_dispatch_observation" },
      ),
    ).rejects.toThrow("instagram_original_binding_mismatch");
    expect(execute).not.toHaveBeenCalled();
  },
);
