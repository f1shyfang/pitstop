import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("./app-media-recovery-sql", () => ({
  createAppMediaRecoverySql: vi.fn(() => ({})),
}));

import type { CreativeIdentityPort } from "../../domain/contracts";
import type { CreativeSql } from "../postgres-creative-repository";
import { createCreativeMediaRuntime } from "./media-runtime";

const identity: CreativeIdentityPort = {
  guardMutation() {},
  async withWorkspaceRead() {
    throw new Error("unused");
  },
  async withWorkspaceMutation() {
    throw new Error("unused");
  },
};
const uploadRequest = () =>
  new Request(
    "https://test.invalid/api/workspaces/workspace/creative/uploads",
    { method: "POST" },
  );

describe("creative media runtime availability", () => {
  it("keeps workspace media, sets, and persona handlers available without media configuration", () => {
    const runtime = createCreativeMediaRuntime(identity, {} as CreativeSql, {
      storage: null,
      quotaForRequest: null,
      probe: null,
    });
    expect(runtime.recovery).toBeNull();
    expect(runtime.mediaCollection.GET).toBeTypeOf("function");
    expect(runtime.sets.GET).toBeTypeOf("function");
    expect(runtime.personas.GET).toBeTypeOf("function");
  });
  it("keeps cleanup recovery available without a decoder while uploads return 503", async () => {
    const quotaForRequest = vi.fn();
    const runtime = createCreativeMediaRuntime(identity, {} as CreativeSql, {
      storage: {} as never,
      billing: {} as never,
      terminalQuotaReconcile: vi.fn(),
      quotaForRequest,
      probe: null,
    });
    expect((await runtime.uploads.POST(uploadRequest())).status).toBe(503);
    expect(quotaForRequest).not.toHaveBeenCalled();
    expect(runtime.recovery?.run).toBeTypeOf("function");
  });
  it.each(["billing", "terminalQuotaReconcile"] as const)(
    "requires %s recovery authority before enabling uploads",
    async (missing) => {
      const quotaForRequest = vi.fn();
      const dependencies = {
        storage: {} as never,
        billing: {} as never,
        terminalQuotaReconcile: vi.fn(),
        quotaForRequest,
        probe: {} as never,
        [missing]: undefined,
      };
      const runtime = createCreativeMediaRuntime(
        identity,
        {} as CreativeSql,
        dependencies,
      );
      expect((await runtime.uploads.POST(uploadRequest())).status).toBe(503);
      expect(quotaForRequest).not.toHaveBeenCalled();
      expect(runtime.recovery).toBeNull();
    },
  );
});
