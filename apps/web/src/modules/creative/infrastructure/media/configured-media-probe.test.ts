import { afterEach, expect, it, vi } from "vitest";

const { local, remote } = vi.hoisted(() => ({
  local: vi.fn(() => ({ inspect: vi.fn() })),
  remote: vi.fn(() => ({ inspect: vi.fn() })),
}));
vi.mock("./decoded-media-probe", () => ({ createDecodedMediaProbe: local }));
vi.mock("./sandbox-decoded-media-probe", () => ({
  createSandboxDecodedMediaProbe: remote,
}));

import { createConfiguredMediaProbe } from "./configured-media-probe";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("retains the local isolated decoder by default", () => {
  vi.stubEnv("CREATIVE_MEDIA_DECODER_PROVIDER", undefined);
  createConfiguredMediaProbe();
  expect(local).toHaveBeenCalledOnce();
  expect(remote).not.toHaveBeenCalled();
});

it("uses only the configured pinned snapshot for the remote decoder", () => {
  vi.stubEnv("CREATIVE_MEDIA_DECODER_PROVIDER", "sandbox");
  vi.stubEnv("CREATIVE_MEDIA_DECODER_SNAPSHOT_ID", "snp_fixture123456");
  createConfiguredMediaProbe();
  expect(remote).toHaveBeenCalledWith({ snapshotId: "snp_fixture123456" });
  expect(local).not.toHaveBeenCalled();
});

it("never falls back when the remote decoder rejects configuration", () => {
  vi.stubEnv("CREATIVE_MEDIA_DECODER_PROVIDER", "sandbox");
  remote.mockImplementationOnce(() => {
    throw new Error("Unavailable");
  });
  expect(createConfiguredMediaProbe).toThrow("Unavailable");
  expect(local).not.toHaveBeenCalled();
});

it("rejects unknown providers before constructing a decoder", () => {
  vi.stubEnv("CREATIVE_MEDIA_DECODER_PROVIDER", "unexpected");
  expect(createConfiguredMediaProbe).toThrow("Unsupported");
  expect(local).not.toHaveBeenCalled();
  expect(remote).not.toHaveBeenCalled();
});
