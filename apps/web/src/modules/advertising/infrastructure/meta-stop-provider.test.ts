import { describe, expect, it, vi } from "vitest";
import {
  createMetaStopProvider,
  type VerifiedMetaStopTarget,
} from "./meta-stop-provider";

const config = { appId: "controlled-app", appSecret: "controlled-secret" };
const targetBody = {
  id: "1002",
  account_id: "1001",
  status: "ACTIVE",
  configured_status: "ACTIVE",
};
const request = () => ({
  token: "controlled-token",
  accountId: "act_1001",
  campaignId: "1002",
  signal: new AbortController().signal,
});

describe("exact Meta campaign pause protocol with controlled transport", () => {
  it("keeps effects disabled by default even after a genuine exact-target read", async () => {
    const transport = vi.fn(async (_url: URL, _options: RequestInit) =>
      Response.json(targetBody),
    );
    const provider = createMetaStopProvider(config, transport);
    const input = request();
    const read = await provider.readCampaign(input);
    if (!read.target) throw new Error("controlled_read_required");
    expect(
      await provider.pauseCampaign({
        token: input.token,
        target: read.target,
        signal: input.signal,
      }),
    ).toMatchObject({ state: "rejected" });
    expect(transport).toHaveBeenCalledOnce();
    expect(transport.mock.calls[0]?.[1]?.method).toBe("GET");
  });
  it("sends only exact-campaign PAUSED and auth fields, never another mutation or an observed-status/spend claim", async () => {
    const calls: Array<{ url: URL; options: RequestInit }> = [];
    const transport = vi.fn(async (url: URL, options: RequestInit) => {
      calls.push({ url, options });
      return Response.json(
        options.method === "GET" ? targetBody : { success: true },
      );
    });
    const provider = createMetaStopProvider(
      { ...config, effectsEnabled: true },
      transport,
    );
    const input = request(),
      read = await provider.readCampaign(input);
    if (!read.target) throw new Error("controlled_read_required");
    expect(
      await provider.pauseCampaign({
        token: input.token,
        target: read.target,
        signal: input.signal,
      }),
    ).toEqual({ state: "confirmed", providerId: "1002" });
    const mutation = calls[1];
    expect(mutation?.url.pathname).toBe("/v26.0/1002");
    expect(mutation?.options.method).toBe("POST");
    const body = new URLSearchParams(String(mutation?.options.body));
    expect([...body.keys()].sort()).toEqual([
      "access_token",
      "appsecret_proof",
      "status",
    ]);
    expect(body.get("status")).toBe("PAUSED");
    expect(mutation?.options.signal).toBeInstanceOf(AbortSignal);
  });
  it("cannot fabricate a target proof from IDs or a serialized successful read", async () => {
    const transport = vi.fn(async (_url: URL, _options: RequestInit) =>
      Response.json(targetBody),
    );
    const provider = createMetaStopProvider(
      { ...config, effectsEnabled: true },
      transport,
    );
    const input = request(),
      read = await provider.readCampaign(input);
    if (!read.target) throw new Error("controlled_read_required");
    const reconstructed = JSON.parse(
      JSON.stringify(read.target),
    ) as VerifiedMetaStopTarget;
    expect(
      await provider.pauseCampaign({
        token: input.token,
        target: reconstructed,
        signal: input.signal,
      }),
    ).toMatchObject({ state: "rejected" });
    expect(
      await provider.pauseCampaign({
        token: "different-token",
        target: read.target,
        signal: input.signal,
      }),
    ).toMatchObject({ state: "rejected" });
    expect(transport).toHaveBeenCalledOnce();
  });
  it.each([
    { ...targetBody, account_id: "9999" },
    { ...targetBody, id: "9999" },
    { ...targetBody, configured_status: "PAUSED" },
    { ...targetBody, status: "DELETED", configured_status: "DELETED" },
  ])(
    "rejects wrong-account, wrong-campaign and ambiguous configured readback %#",
    async (body) => {
      const transport = vi.fn(async (_url: URL, _options: RequestInit) =>
        Response.json(body),
      );
      const provider = createMetaStopProvider(
        { ...config, effectsEnabled: true },
        transport,
      );
      expect((await provider.readCampaign(request())).target).toBeNull();
      expect(transport).toHaveBeenCalledOnce();
    },
  );
  it("retains an ambiguous original outcome and cannot reuse its target to repeat the POST", async () => {
    const transport = vi.fn(async (_url: URL, options: RequestInit) => {
      if (options.method === "GET") return Response.json(targetBody);
      throw new Error("controlled_lost_response");
    });
    const provider = createMetaStopProvider(
      { ...config, effectsEnabled: true },
      transport,
    );
    const input = request(),
      read = await provider.readCampaign(input);
    if (!read.target) throw new Error("controlled_read_required");
    const pause = {
      token: input.token,
      target: read.target,
      signal: input.signal,
    };
    expect(await provider.pauseCampaign(pause)).toMatchObject({
      state: "unknown",
    });
    expect(await provider.pauseCampaign(pause)).toMatchObject({
      state: "rejected",
    });
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it("aborts before actual transport without inventing original no-effects or quiescence proof", async () => {
    const transport = vi.fn(async (_url: URL, _options: RequestInit) =>
      Response.json(targetBody),
    );
    const provider = createMetaStopProvider(
      { ...config, effectsEnabled: true },
      transport,
    );
    const input = request(),
      read = await provider.readCampaign(input);
    if (!read.target) throw new Error("controlled_read_required");
    const signal = AbortSignal.abort();
    expect(
      (await provider.readCampaign({ ...input, signal })).target,
    ).toBeNull();
    expect(
      await provider.pauseCampaign({
        token: input.token,
        target: read.target,
        signal,
      }),
    ).toMatchObject({ state: "unknown" });
    expect(transport).toHaveBeenCalledOnce();
  });
});
