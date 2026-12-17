import { createHash, webcrypto } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { childCreateCommandText } from "../application/child-create-contract";
import {
  type ChildCreateMarker,
  childCreationHash,
  childCreationPath,
  hierarchyContainsCreation,
  verifyChildCreationReceipt,
} from "./child-create-recovery";

afterEach(() => vi.unstubAllGlobals());
const campaignId = "10000000-0000-4000-8000-000000000001",
  setId = "10000000-0000-4000-8000-000000000002",
  childId = "10000000-0000-4000-8000-000000000003";
const marker: ChildCreateMarker = {
  version: 1,
  scopeDigest: "a".repeat(64),
  operation: "ad.create",
  campaignId,
  adSetId: setId,
  requestKey: "original-request-key-001",
  commandHash: "b".repeat(64),
  expectedRevision: 6,
};
const receipt = {
  protocol: "advertising.child-create.v1",
  operation: "ad.create",
  campaignId,
  adSetId: setId,
  childId,
  requestKey: marker.requestKey,
  commandHash: marker.commandHash,
  campaignRevisionAfterCreate: 7,
};
it("matches server SHA256 over canonical original parsed command without persisting its text", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const text = childCreateCommandText({
    operation: "ad.create",
    campaignId,
    adSetId: setId,
    workspaceId: setId,
    actorId: childId,
    body: {
      expectedRevision: 6,
      ad: {
        name: "Original",
        message: "",
        creativeReference: childId,
        creativeVersion: "exact-v1",
      },
    },
  });
  expect(await childCreationHash(text)).toBe(
    createHash("sha256").update(text).digest("hex"),
  );
  expect(childCreationPath(marker)).toBe(
    `/api/advertising/:workspaceId/campaigns/${campaignId}/ad-sets/${setId}/ads`,
  );
});
it("requires exact receipt identity, birth revision and full current hierarchy, including historical archived children", () => {
  const verified = verifyChildCreationReceipt(receipt, marker);
  const row = {
    id: campaignId,
    revision: 9,
    lifecycle: "archived",
    adSets: [
      {
        id: setId,
        archivedAt: "2028-01-01T00:00:00Z",
        ads: [{ id: childId, archivedAt: "2028-01-01T00:00:00Z" }],
      },
    ],
  };
  expect(hierarchyContainsCreation(row, marker, verified)).toBe(true);
  for (const change of [
    { commandHash: "f".repeat(64) },
    { requestKey: "different-key-0001" },
    { campaignId: setId },
    { adSetId: campaignId },
    { campaignRevisionAfterCreate: 8 },
    { operation: "adset.create" },
    { unknown: "extra" },
  ])
    expect(() =>
      verifyChildCreationReceipt({ ...receipt, ...change }, marker),
    ).toThrow();
  expect(
    hierarchyContainsCreation({ ...row, revision: 6 }, marker, verified),
  ).toBe(false);
  expect(
    hierarchyContainsCreation({ ...row, id: setId }, marker, verified),
  ).toBe(false);
  expect(
    hierarchyContainsCreation(
      { ...row, adSets: [{ id: setId, ads: [{ id: setId }] }] },
      marker,
      verified,
    ),
  ).toBe(false);
});
