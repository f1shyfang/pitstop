import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { CreativeIdentityPort } from "../../domain/contracts";
import type { CreativeSql } from "../postgres-creative-repository";
import { createCreativeMediaRuntime } from "./media-runtime";

describe("creative media runtime without external media configuration", () => {
  it("keeps workspace media, sets, and persona handlers available while upload recovery stays unavailable", () => {
    const runtime = createCreativeMediaRuntime(
      {} as CreativeIdentityPort,
      {} as CreativeSql,
      { storage: null, quota: null, probe: null },
    );
    expect(runtime.recovery).toBeNull();
    expect(runtime.mediaCollection.GET).toBeTypeOf("function");
    expect(runtime.sets.GET).toBeTypeOf("function");
    expect(runtime.personas.GET).toBeTypeOf("function");
  });
});
