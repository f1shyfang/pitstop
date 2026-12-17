import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";

const m = vi.hoisted(() => ({
  actor: vi.fn(),
  workspace: vi.fn(),
  once: vi.fn(),
  read: vi.fn(),
  set: vi.fn(),
  ad: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("@/lib/auth/actor", () => ({ requireActor: m.actor }));
vi.mock("@/lib/auth/workspace", () => ({ withWorkspaceMutation: m.workspace }));
vi.mock("./child-create", () => ({
  createChildOnce: m.once,
  readChildCreation: m.read,
}));
vi.mock("./repository", () => ({
  createAdSet: m.set,
  createAd: m.ad,
  archiveAd: vi.fn(),
  archiveAdSet: vi.fn(),
  archiveCampaign: vi.fn(),
  createCampaign: vi.fn(),
  getCampaign: vi.fn(),
  listCampaigns: vi.fn(),
  updateAd: vi.fn(),
  updateAdSet: vi.fn(),
  updateCampaign: vi.fn(),
}));
vi.mock("../application/audit", () => ({ recordAdvertisingAudit: m.audit }));
vi.mock("./pilot-campaign-actions", () => ({
  readAdvertisingCampaignCapacityActionInTransaction: vi.fn(),
}));

import {
  POST as postAd,
  GET as readAd,
} from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/ad-sets/[adSetId]/ads/route";
import {
  POST as postSet,
  GET as readSet,
} from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/ad-sets/route";

const workspaceId = "10000000-0000-4000-8000-000000000001",
  actorId = "10000000-0000-4000-8000-000000000002",
  campaignId = "10000000-0000-4000-8000-000000000003",
  setId = "10000000-0000-4000-8000-000000000004",
  childId = "10000000-0000-4000-8000-000000000005";
afterEach(() => vi.unstubAllEnvs());
const key = "child-route-key-0001",
  path = `https://local.test/api/advertising/${workspaceId}/campaigns/${campaignId}/ad-sets`;
const receipt = {
  protocol: "advertising.child-create.v1",
  operation: "adset.create",
  requestKey: key,
  commandHash: "a".repeat(64),
  childId: setId,
  campaignId,
  adSetId: setId,
  campaignRevisionAfterCreate: 2,
};
function request(url = path, body?: unknown, header: string | null = key) {
  return new Request(url, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      origin: "https://local.test",
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      ...(header === null ? {} : { "Idempotency-Key": header }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("APP_ORIGIN", "https://local.test");
  m.actor.mockResolvedValue({ userId: actorId });
  m.workspace.mockImplementation(async (actor, workspace, role, run) => {
    expect(actor.userId).toBe(actorId);
    expect(workspace).toBe(workspaceId);
    expect(role).toBe("owner");
    return run({}, { workspaceId, actor, role });
  });
  m.set.mockResolvedValue({
    id: setId,
    name: "Draft",
    createdAt: new Date("2028-01-01T00:00:00Z"),
  });
  m.ad.mockResolvedValue({ id: childId, name: "Ad" });
  m.once.mockResolvedValue({
    id: setId,
    name: "Current",
    creationReceipt: receipt,
    replayed: true,
  });
  m.read.mockResolvedValue(receipt);
});
it("preserves keyless POST200 child fields and one audit, adds receipt only when keyed", async () => {
  const legacy = await postSet(
    request(path, { expectedRevision: 1, adSet: { name: " Draft " } }, null),
  );
  expect(legacy.status).toBe(200);
  expect((await legacy.json()).data).toEqual({
    id: setId,
    name: "Draft",
    createdAt: "2028-01-01T00:00:00.000Z",
  });
  expect(m.audit).toHaveBeenCalledTimes(1);
  expect(m.once).not.toHaveBeenCalled();
  const response = await postSet(
    request(path, { expectedRevision: 1, adSet: { name: " Draft " } }),
  );
  expect(response.status).toBe(200);
  expect((await response.json()).data).toMatchObject({
    id: setId,
    replayed: true,
    creationReceipt: receipt,
  });
  expect(m.once.mock.calls[0][3]).toEqual({
    expectedRevision: 1,
    adSet: { name: "Draft" },
  });
  expect(m.audit).toHaveBeenCalledTimes(1);
  const adResponse = await postAd(
    request(`${path}/${setId}/ads`, {
      expectedRevision: 2,
      ad: { name: "Ad", message: "" },
    }),
  );
  expect(adResponse.status).toBe(200);
  expect(m.once.mock.calls[1][2]).toMatchObject({
    operation: "ad.create",
    adSetId: setId,
  });
  expect(m.once.mock.calls[1][3]).toEqual({
    expectedRevision: 2,
    ad: { name: "Ad", message: "" },
  });
});
it("uses owner-only header GET on exact collection paths and rejects query keys or absent headers", async () => {
  const response = await readSet(request());
  expect(response.status).toBe(200);
  expect((await response.json()).data).toEqual(receipt);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(m.read.mock.calls[0][2]).toEqual({
    operation: "adset.create",
    requestKey: key,
    campaignId,
    adSetId: null,
  });
  expect((await readAd(request(`${path}/${setId}/ads`))).status).toBe(200);
  expect(m.read.mock.calls[1][2]).toMatchObject({
    operation: "ad.create",
    adSetId: setId,
  });
  for (const url of [
    `${path}?creationKey=${key}`,
    `${path}?limit=1`,
    `${path}?cursor=foo`,
  ])
    expect((await readSet(request(url))).status).toBe(400);
  expect((await readSet(request(path, undefined, null))).status).toBe(400);
  expect(m.once).not.toHaveBeenCalled();
  expect(m.audit).not.toHaveBeenCalled();
  m.read.mockRejectedValue(
    new IdentityError("NOT_FOUND", "Resource not found"),
  );
  expect((await readSet(request())).status).toBe(404);
});
it("rejects malformed keys, unsafe keyed revisions, unknown fields and nonfinite JSON before writes", async () => {
  for (const header of ["", "short", "valid-length with-space"]) {
    expect(
      (
        await postSet(
          request(
            path,
            { expectedRevision: 1, adSet: { name: "Draft" } },
            header,
          ),
        )
      ).status,
    ).toBe(400);
  }
  expect(
    (
      await postSet(
        request(path, {
          expectedRevision: 9000000000000000,
          adSet: { name: "Draft" },
        }),
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await postAd(
        request(`${path}/${setId}/ads`, {
          expectedRevision: 1,
          ad: { name: "Ad", id: childId },
        }),
      )
    ).status,
  ).toBe(400);
  const raw = new Request(path, {
    method: "POST",
    headers: {
      origin: "https://local.test",
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      "Idempotency-Key": key,
    },
    body: '{"expectedRevision":1,"adSet":{"name":"Draft","targeting":{"overflow":1e309}}}',
  });
  expect((await postSet(raw)).status).toBe(400);
  expect(m.once).not.toHaveBeenCalled();
  expect(m.set).not.toHaveBeenCalled();
  expect(m.audit).not.toHaveBeenCalled();
});
it("does not infer receipt authority when the owner workspace guard refuses", async () => {
  m.workspace.mockRejectedValue(
    new IdentityError("FORBIDDEN", "Owner required"),
  );
  expect((await readSet(request())).status).toBe(403);
  expect(
    (
      await postSet(
        request(path, { expectedRevision: 1, adSet: { name: "Draft" } }),
      )
    ).status,
  ).toBe(403);
  expect(m.read).not.toHaveBeenCalled();
  expect(m.once).not.toHaveBeenCalled();
});
