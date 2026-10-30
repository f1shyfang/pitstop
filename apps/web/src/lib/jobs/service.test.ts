import { afterEach, describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import {
  assertOutboundBillingRecoveryCapability,
  assertServiceCapability,
  outboundBillingRecoveryCapabilityForCli,
  requireOutboundBillingRecoveryCapability,
  requireServiceCapability,
  requireServiceWorkspaceInTransaction,
  serviceCapabilityForCli,
  withServiceWorkspaceMutation,
} from "./service";

const priorToken = process.env.INTERNAL_JOB_TOKEN,
  priorScopes = process.env.INTERNAL_JOB_SCOPES;
const validToken = "synthetic-test-token-0123456789abcdef";
afterEach(() => {
  if (priorToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
  else process.env.INTERNAL_JOB_TOKEN = priorToken;
  if (priorScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
  else process.env.INTERNAL_JOB_SCOPES = priorScopes;
});
describe("purpose-scoped service capabilities", () => {
  it("issues a capability only for an authenticated enabled purpose", () => {
    process.env.INTERNAL_JOB_TOKEN = validToken;
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
    const request = new Request("https://app.test/api/internal", {
      headers: { authorization: `Bearer ${validToken}` },
    });
    expect(requireServiceCapability(request, "identity.jobs.run").purpose).toBe(
      "identity.jobs.run",
    );
    expect(() =>
      requireServiceCapability(
        new Request("https://app.test/api/internal"),
        "identity.jobs.run",
      ),
    ).toThrowError(IdentityError);
    expect(() =>
      requireServiceCapability(request, "billing.jobs.run"),
    ).toThrowError(IdentityError);
    expect(() =>
      requireServiceCapability(
        new Request("https://app.test/api/internal", {
          headers: { authorization: validToken },
        }),
        "identity.jobs.run",
      ),
    ).toThrowError(IdentityError);
    process.env.INTERNAL_JOB_TOKEN = "short";
    expect(() =>
      requireServiceCapability(request, "identity.jobs.run"),
    ).toThrowError(IdentityError);
  });
  it("issues a recovery-only capability under its own service scope", () => {
    process.env.INTERNAL_JOB_TOKEN = validToken;
    process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
    expect(() => outboundBillingRecoveryCapabilityForCli()).toThrowError(
      IdentityError,
    );
    process.env.INTERNAL_JOB_SCOPES =
      "creative.jobs.run,creative.outbound.billing.reconcile";
    const request = new Request("https://app.test/internal/reconcile", {
      headers: { authorization: `Bearer ${validToken}` },
    });
    const capability = requireOutboundBillingRecoveryCapability(request);
    expect(capability.purpose).toBe("creative.outbound.billing.reconcile");
    expect(() =>
      assertOutboundBillingRecoveryCapability({
        purpose: "creative.outbound.billing.reconcile",
      } as never),
    ).toThrowError(IdentityError);
    process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
    expect(() =>
      assertOutboundBillingRecoveryCapability(capability),
    ).toThrowError(IdentityError);
  });
  it("locks the workspace first and derives role from current transaction rows", async () => {
    process.env.INTERNAL_JOB_TOKEN = validToken;
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
    const capability = serviceCapabilityForCli("identity.jobs.run");
    const events: string[] = [];
    const rows = [
      [{ ownerUserId: "owner-current" }],
      [{ userId: "owner-current" }],
    ];
    let selectIndex = 0;
    const tx = {
      execute: vi.fn(async () => {
        events.push("workspace-lock");
      }),
      select: vi.fn(() => {
        const index = selectIndex++;
        return {
          from: () => ({
            where: () => ({
              limit: async () => {
                events.push(index === 0 ? "workspace-read" : "membership-read");
                return rows[index];
              },
            }),
          }),
        };
      }),
    } as never;

    const context = await requireServiceWorkspaceInTransaction(
      tx,
      capability,
      { workspaceId: "workspace-id", initiatorUserId: "owner-current" },
      "owner",
    );
    expect(events).toEqual([
      "workspace-lock",
      "workspace-read",
      "membership-read",
    ]);
    expect(context.role).toBe("owner");
    expect(context.service).toBe(capability);
  });

  it("permits trusted CLI construction and rejects structural forgery before database access", async () => {
    process.env.INTERNAL_JOB_TOKEN = validToken;
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
    const genuine = serviceCapabilityForCli("identity.jobs.run");
    expect(genuine.purpose).toBe("identity.jobs.run");
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run,billing.jobs.run";
    expect(() =>
      assertServiceCapability(genuine, "billing.jobs.run"),
    ).toThrowError(IdentityError);
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
    const forged = { purpose: "identity.jobs.run" } as Parameters<
      typeof withServiceWorkspaceMutation
    >[0];
    expect(() =>
      withServiceWorkspaceMutation(
        forged,
        { workspaceId: "x", initiatorUserId: "y" },
        "owner",
        async () => undefined,
      ),
    ).toThrowError(IdentityError);
    const execute = vi.fn();
    const tx = { execute } as never;
    await expect(
      requireServiceWorkspaceInTransaction(
        tx,
        forged,
        { workspaceId: "x", initiatorUserId: "y" },
        "owner",
      ),
    ).rejects.toThrowError(IdentityError);
    expect(execute).not.toHaveBeenCalled();
  });
});
