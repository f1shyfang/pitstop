import { afterEach, describe, expect, it } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import {
  requireServiceCapability,
  serviceCapabilityForCli,
  withServiceWorkspaceMutation,
} from "./service";

const priorToken = process.env.INTERNAL_JOB_TOKEN,
  priorScopes = process.env.INTERNAL_JOB_SCOPES;
afterEach(() => {
  if (priorToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
  else process.env.INTERNAL_JOB_TOKEN = priorToken;
  if (priorScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
  else process.env.INTERNAL_JOB_SCOPES = priorScopes;
});
describe("purpose-scoped service capabilities", () => {
  it("issues a capability only for an authenticated enabled purpose", () => {
    process.env.INTERNAL_JOB_TOKEN = "synthetic-test-token";
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
    const request = new Request("https://app.test/api/internal", {
      headers: { authorization: "Bearer synthetic-test-token" },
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
  });
  it("permits trusted CLI construction and rejects structural forgery before database access", () => {
    process.env.INTERNAL_JOB_TOKEN = "synthetic-test-token";
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
    expect(serviceCapabilityForCli("identity.jobs.run").purpose).toBe(
      "identity.jobs.run",
    );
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
  });
});
