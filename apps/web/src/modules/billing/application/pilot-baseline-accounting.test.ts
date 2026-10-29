import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import {
  applyPilotBaselineTransition,
  type PilotBaselineTransition,
} from "./pilot-baseline-accounting";
import type { PilotTotals } from "./pilot-ports";

const verified = (used: string, held: string): PilotTotals => ({
  state: "verified",
  used,
  held,
  knownUsedLowerBound: used,
  knownHeldLowerBound: held,
});

const allocation = {
  allocationId: "20000000-0000-4000-8000-000000000001",
  lifecycleGeneration: "1",
  effectId: "20000000-0000-4000-8000-000000000002",
};

describe("verified pilot capacity baseline transitions", () => {
  it("permits nonincreasing cleanup above the fixed cap and exact replay", () => {
    const released = applyPilotBaselineTransition({
      meter: "intelligence.competitors",
      limit: "10",
      totals: verified("12", "0"),
      transition: {
        kind: "release_used",
        ...allocation,
        units: "1",
        representedUnits: "1",
      },
    });
    expect(released).toEqual({
      totals: verified("11", "0"),
      overLimit: true,
      remaining: "0",
    });

    expect(
      applyPilotBaselineTransition({
        meter: "intelligence.competitors",
        limit: "10",
        totals: verified("11", "0"),
        transition: {
          kind: "replay",
          effectId: "20000000-0000-4000-8000-000000000002",
        },
      }),
    ).toEqual({
      totals: verified("11", "0"),
      overLimit: true,
      remaining: "0",
    });
  });

  it("allows an original held allocation to become used without increasing total", () => {
    expect(
      applyPilotBaselineTransition({
        meter: "publishing.connections",
        limit: "5",
        totals: verified("9", "3"),
        transition: {
          kind: "capture_held",
          ...allocation,
          units: "3",
          representedUnits: "3",
        },
      }),
    ).toEqual({
      totals: verified("12", "0"),
      overLimit: true,
      remaining: "0",
    });
  });

  it("denies new admission, restore, and zero-net release-plus-replacement when over cap", () => {
    const blocked: PilotBaselineTransition = {
      kind: "admit",
      grantState: "active",
      mutationBindingReady: true,
      allocationId: "20000000-0000-4000-8000-000000000003",
      lifecycleGeneration: "1",
      units: "1",
    };
    expect(() =>
      applyPilotBaselineTransition({
        meter: "planning.campaigns",
        limit: "10",
        totals: verified("12", "0"),
        transition: blocked,
      }),
    ).toThrow(/over_limit_admission_denied/);
    expect(() =>
      applyPilotBaselineTransition({
        meter: "planning.campaigns",
        limit: "10",
        totals: verified("12", "0"),
        transition: { ...blocked, kind: "restore" },
      }),
    ).toThrow(/over_limit_admission_denied/);
    const afterRelease = applyPilotBaselineTransition({
      meter: "planning.campaigns",
      limit: "10",
      totals: verified("12", "0"),
      transition: {
        kind: "release_used",
        ...allocation,
        units: "1",
        representedUnits: "1",
      },
    });
    expect(() =>
      applyPilotBaselineTransition({
        meter: "planning.campaigns",
        limit: "10",
        totals: afterRelease.totals,
        transition: {
          ...blocked,
          allocationId: "20000000-0000-4000-8000-000000000004",
        },
      }),
    ).toThrow(/over_limit_admission_denied/);
  });

  it("keeps incomplete inventories unavailable and refuses guessed admission", () => {
    const totals: PilotTotals = {
      state: "unavailable",
      used: null,
      held: null,
      knownUsedLowerBound: "2",
      knownHeldLowerBound: "1",
      reason: "missing_measurement",
    };
    expect(() =>
      applyPilotBaselineTransition({
        meter: "storage.bytes",
        limit: "1073741824",
        totals,
        transition: {
          kind: "admit",
          grantState: "active",
          mutationBindingReady: true,
          allocationId: "20000000-0000-4000-8000-000000000003",
          lifecycleGeneration: "1",
          units: "1",
        },
      }),
    ).toThrow(/opening_baseline_unavailable/);
  });

  it("releases only the persisted component represented by an opening allocation", () => {
    const totals: PilotTotals = {
      state: "unavailable",
      used: null,
      held: null,
      knownUsedLowerBound: "2",
      knownHeldLowerBound: "1",
      reason: "reconciliation_required",
    };
    expect(
      applyPilotBaselineTransition({
        meter: "intelligence.competitors",
        limit: "10",
        totals,
        transition: {
          kind: "release_used",
          ...allocation,
          units: "1",
          representedUnits: "0",
        },
      }).totals,
    ).toEqual(totals);
    expect(() =>
      applyPilotBaselineTransition({
        meter: "intelligence.competitors",
        limit: "10",
        totals,
        transition: {
          kind: "release_used",
          ...allocation,
          units: "1",
          representedUnits: "3",
        },
      }),
    ).toThrow(/invalid_transition_proof/);
  });
});

describe("pilot capacity backing SQL", () => {
  it("persists opening allocations, over-limit totals, and unavailable lower bounds from the production DDL", async () => {
    const source = await readFile(
      new URL("../infrastructure/pilot-schema.sql", import.meta.url),
      "utf8",
    );
    const embedded = new PGlite();
    try {
      await embedded.exec(`
        CREATE TABLE identity_workspaces (id uuid PRIMARY KEY);
        CREATE TABLE users (id uuid PRIMARY KEY);
        CREATE TABLE identity_audit_events (id uuid PRIMARY KEY);
        CREATE TABLE billing_pilot_reservations (
          id uuid PRIMARY KEY, workspace_id uuid NOT NULL, grant_id uuid NOT NULL,
          UNIQUE (id, workspace_id, grant_id)
        );
        CREATE TABLE billing_pilot_reservation_lines (
          reservation_id uuid NOT NULL, workspace_id uuid NOT NULL, meter varchar(80) NOT NULL,
          UNIQUE (reservation_id, workspace_id, meter)
        );
      `);

      for (const name of [
        "billing_pilot_policies",
        "billing_pilot_grants",
        "billing_pilot_usage",
        "billing_pilot_opening_headers",
        "billing_pilot_opening_meter_snapshots",
        "billing_pilot_opening_entries",
        "billing_pilot_resource_allocations",
        "billing_pilot_allocation_generations",
      ]) {
        const statement = source.match(
          new RegExp(`CREATE TABLE ${name} \\([\\s\\S]*?\\n\\);`),
        )?.[0];
        if (!statement) throw new Error(`Missing production DDL for ${name}`);
        await embedded.exec(statement);
      }
      const usageSnapshotFk = source.match(
        /ALTER TABLE billing_pilot_usage ADD CONSTRAINT billing_pilot_usage_opening_snapshot_fk[\s\S]*?ON DELETE RESTRICT\s+DEFERRABLE INITIALLY DEFERRED;/,
      )?.[0];
      if (!usageSnapshotFk) throw new Error("Missing production usage snapshot FK");
      await embedded.exec(usageSnapshotFk);

      const workspace = "30000000-0000-4000-8000-000000000001";
      const actor = "30000000-0000-4000-8000-000000000002";
      const grant = "30000000-0000-4000-8000-000000000003";
      const operation = "30000000-0000-4000-8000-000000000004";
      const audit = "30000000-0000-4000-8000-000000000005";
      const header = "30000000-0000-4000-8000-000000000006";
      const competitor = "30000000-0000-4000-8000-000000000007";
      const allocation = "30000000-0000-4000-8000-000000000008";
      const policyHash = "a".repeat(64);
      const entryHash = "b".repeat(64);
      const sourceHash = "c".repeat(64);
      const fingerprint = "d".repeat(64);

      await embedded.exec(`
        INSERT INTO identity_workspaces VALUES ('${workspace}');
        INSERT INTO users VALUES ('${actor}');
        INSERT INTO identity_audit_events VALUES ('${audit}');
        INSERT INTO billing_pilot_policies (policy_version, policy_hash, policy_document)
          VALUES ('pilot-v1', '${policyHash}', '{}');
        INSERT INTO billing_pilot_grants
          (id, workspace_id, policy_version, policy_hash, source, source_operation_id, issued_by)
          VALUES ('${grant}', '${workspace}', 'pilot-v1', '${policyHash}', 'owner_enrollment', '${operation}', '${actor}');
        INSERT INTO billing_pilot_opening_headers
          (id, grant_id, workspace_id, policy_version, policy_hash, sequence, cutover_at, captured_at,
           issuer_actor_id, source_kind, collector_version, collector_source_hash, inventory_hash, provenance, audit_id)
          VALUES ('${header}', '${grant}', '${workspace}', 'pilot-v1', '${policyHash}', 1,
                  '2026-10-29T00:00:00Z', '2026-10-29T00:00:01Z', '${actor}', 'initial_enrollment',
                  'collector-v1', '${sourceHash}', '${entryHash}', '{}', '${audit}');
        INSERT INTO billing_pilot_opening_meter_snapshots
          (header_id, workspace_id, grant_id, header_sequence, meter, totals_state, used, held,
           known_used_lower_bound, known_held_lower_bound, reason, entry_count, entry_hash, collector_version, source_summary_hash)
          VALUES
          ('${header}', '${workspace}', '${grant}', 1, 'intelligence.competitors', 'verified', 12, 0, 12, 0, NULL, 1, '${entryHash}', 'collector-v1', '${sourceHash}'),
          ('${header}', '${workspace}', '${grant}', 1, 'storage.bytes', 'unavailable', NULL, NULL, 8, 2, 'missing_measurement', 1, '${entryHash}', 'collector-v1', '${sourceHash}');
        INSERT INTO billing_pilot_opening_entries
          (header_id, workspace_id, grant_id, meter, entry_ordinal, source_kind, source_id,
           source_fingerprint, resource_kind, resource_id, classification, quantity, known_lower_bound,
           known_used_lower_bound, known_held_lower_bound, backing_provenance, source_version, backing_hash)
          VALUES
          ('${header}', '${workspace}', '${grant}', 'intelligence.competitors', 0, 'intelligence_competitor', '${competitor}',
           '${fingerprint}', 'competitor', '${competitor}', 'used', 12, 12, 12, 0,
           '{"protocol":"mvp-opening-backing-v1","kind":"precutover_inventory"}', '1', '${entryHash}'),
          ('${header}', '${workspace}', '${grant}', 'storage.bytes', 0, 'creative_media', '${operation}',
           '${fingerprint}', NULL, NULL, 'unresolved', NULL, 10, 8, 2,
           '{"protocol":"mvp-opening-backing-v1","kind":"unavailable","reason":"missing_measurement"}', '1', '${sourceHash}');
        INSERT INTO billing_pilot_usage
          (grant_id, workspace_id, meter, meter_kind, meter_limit, used, held, totals_state,
           known_used_lower_bound, known_held_lower_bound, unavailable_reason, opening_header_id, opening_meter_sequence)
          VALUES
          ('${grant}', '${workspace}', 'intelligence.competitors', 'capacity', 10, 12, 0, 'verified', 12, 0, NULL, '${header}', 1),
          ('${grant}', '${workspace}', 'storage.bytes', 'capacity', 1073741824, NULL, NULL, 'unavailable', 8, 2, 'missing_measurement', '${header}', 1);
        INSERT INTO billing_pilot_resource_allocations
          (id, workspace_id, grant_id, meter, producer, resource_kind, resource_id, current_generation, row_version)
          VALUES ('${allocation}', '${workspace}', '${grant}', 'intelligence.competitors', 'intelligence', 'competitor', '${competitor}', 1, 1);
        INSERT INTO billing_pilot_allocation_generations
          (allocation_id, generation, workspace_id, grant_id, meter, backing, opening_header_id,
           opening_entry_ordinal, reservation_id, birth_operation_id, state, quantity, current_effect_id, row_version)
          VALUES ('${allocation}', 1, '${workspace}', '${grant}', 'intelligence.competitors', 'opening_capacity',
                  '${header}', 0, NULL, '${operation}', 'used', 12, NULL, 1);
      `);

      const totals = await embedded.query<{
        meter: string;
        totals_state: string;
        used: number | null;
        held: number | null;
        known_used_lower_bound: number;
        known_held_lower_bound: number;
      }>(`
        SELECT meter, totals_state, used, held, known_used_lower_bound, known_held_lower_bound
        FROM billing_pilot_usage ORDER BY meter
      `);
      expect(totals.rows).toEqual([
        {
          meter: "intelligence.competitors",
          totals_state: "verified",
          used: 12,
          held: 0,
          known_used_lower_bound: 12,
          known_held_lower_bound: 0,
        },
        {
          meter: "storage.bytes",
          totals_state: "unavailable",
          used: null,
          held: null,
          known_used_lower_bound: 8,
          known_held_lower_bound: 2,
        },
      ]);
      const backing = await embedded.query<{ backing: string; quantity: number }>(`
        SELECT generation.backing, generation.quantity
        FROM billing_pilot_allocation_generations AS generation
        JOIN billing_pilot_opening_entries AS entry
          ON entry.header_id = generation.opening_header_id
         AND entry.entry_ordinal = generation.opening_entry_ordinal
         AND entry.meter = generation.meter
        WHERE generation.allocation_id = '${allocation}'
      `);
      expect(backing.rows).toEqual([{ backing: "opening_capacity", quantity: 12 }]);
      await expect(
        embedded.query(`
          INSERT INTO billing_pilot_usage
            (grant_id, workspace_id, meter, meter_kind, meter_limit, used, held, totals_state,
             known_used_lower_bound, known_held_lower_bound, unavailable_reason, opening_header_id, opening_meter_sequence)
          VALUES ('${grant}', '${workspace}', 'publishing.connections', 'capacity', 5,
                  0, 0, 'unavailable', 8, 2, 'missing_measurement', '${header}', 1)
        `),
      ).rejects.toThrow();
    } finally {
      await embedded.close();
    }
  });
});
