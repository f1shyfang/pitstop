import { describe, expect, it } from "vitest";
import { PilotPersistenceError } from "./pilot-repository";
import { createPilotRuntime } from "./pilot-runtime";

describe("persistent pilot runtime", () => {
  it("denies settlement when no persisted producer verifier is bound", () => {
    const runtime = createPilotRuntime();
    expect(() =>
      runtime.settlePilotActionInTransaction(
        null as never,
        null as never,
        null as never,
      ),
    ).toThrowError(PilotPersistenceError);
    expect(() =>
      runtime.settlePilotOwnerConnectionInTransaction(
        null as never,
        null as never,
        null as never,
      ),
    ).toThrowError(PilotPersistenceError);
  });

  it("does not expose a success fallback for capacity lifecycle proofs", () => {
    const runtime = createPilotRuntime();
    expect(() =>
      runtime.commitPilotOwnerCapacityInTransaction(
        null as never,
        null as never,
        null as never,
      ),
    ).toThrowError(PilotPersistenceError);
    expect(() =>
      runtime.releasePilotOwnerCapacityInTransaction(
        null as never,
        null as never,
        null as never,
      ),
    ).toThrowError(PilotPersistenceError);
  });
});
