import { describe, expect, it } from "vitest";
import {
  localAdvertisingCancellationHash,
  localAdvertisingCancellationSchema,
} from "./stopping";

const command = {
  expectedRevision: 1,
  expectedIntentGeneration: 1,
  requestKey: "00000000-0000-4000-8000-000000000001",
};
const principal = {
  workspaceId: "workspace",
  actorId: "owner",
  campaignId: "campaign",
};
describe("explicit local Advertising cancellation commands", () => {
  it("requires exact revision/generation and refuses remote authority or caller actors", () => {
    expect(localAdvertisingCancellationSchema.parse(command)).toEqual(command);
    for (const extra of [
      { actorId: "another" },
      { remotePaused: true },
      { confirmRemotePause: true },
      { entitled: true },
    ])
      expect(
        localAdvertisingCancellationSchema.safeParse({ ...command, ...extra })
          .success,
      ).toBe(false);
    for (const value of [0, -1, 1.5, Number.MAX_SAFE_INTEGER, NaN, Infinity])
      expect(
        localAdvertisingCancellationSchema.safeParse({
          ...command,
          expectedIntentGeneration: value,
        }).success,
      ).toBe(false);
  });
  it("binds principal, resource, original revision and generation while permitting a separate coalescing lookup key", () => {
    const hash = localAdvertisingCancellationHash(principal, command);
    expect(hash).toMatch(/^[a-f0-9]{64}$/u);
    expect(
      localAdvertisingCancellationHash(principal, {
        ...command,
        requestKey: "00000000-0000-4000-8000-000000000002",
      }),
    ).toBe(hash);
    for (const changed of [
      { workspaceId: "foreign" },
      { actorId: "successor" },
      { campaignId: "other" },
    ])
      expect(
        localAdvertisingCancellationHash({ ...principal, ...changed }, command),
      ).not.toBe(hash);
    expect(
      localAdvertisingCancellationHash(principal, {
        ...command,
        expectedRevision: 2,
      }),
    ).not.toBe(hash);
    expect(
      localAdvertisingCancellationHash(principal, {
        ...command,
        expectedIntentGeneration: 2,
      }),
    ).not.toBe(hash);
  });
});
