import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { policyId } from "./decoded-media-policy-id.json";

const state = vi.hoisted(() => ({
  create: vi.fn(),
  stop: vi.fn(),
  writeFiles: vi.fn(),
  runCommand: vi.fn(),
}));
vi.mock("@vercel/sandbox", () => ({ Sandbox: { create: state.create } }));

import {
  createSandboxDecodedMediaProbe,
  isSandboxDecodedMediaProbeAvailable,
} from "./sandbox-decoded-media-probe";

function command(data: unknown, exitCode = 0) {
  return {
    logs: () =>
      Object.assign(
        (async function* () {
          yield {
            stream: "stdout",
            data: typeof data === "string" ? data : JSON.stringify(data),
          };
        })(),
        { close: vi.fn() },
      ),
    wait: vi.fn().mockResolvedValue({ exitCode }),
  };
}
const snapshotId = "snp_abcdefghijk";
beforeEach(() => {
  vi.stubEnv("VERCEL_OIDC_TOKEN", "host-only-secret");
  state.create.mockResolvedValue(state);
  state.stop.mockResolvedValue(undefined);
  state.writeFiles.mockResolvedValue(undefined);
  state.runCommand
    .mockResolvedValueOnce(command({ version: 1, policyId }))
    .mockResolvedValueOnce(
      command({
        version: 1,
        inspection: { kind: "image", mime: "image/png", width: 16, height: 16 },
      }),
    );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});
describe("disposable decoder lifecycle", () => {
  it("creates one closed VM per file and stops each one", async () => {
    const probe = createSandboxDecodedMediaProbe({ snapshotId });
    await expect(
      probe.inspect(new Uint8Array([1]), "image/png"),
    ).resolves.toMatchObject({ width: 16 });
    expect(state.create).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { type: "snapshot", snapshotId },
        persistent: false,
        networkPolicy: "deny-all",
        ports: [],
        resources: { vcpus: 1 },
        timeout: 45_000,
      }),
    );
    expect(state.create.mock.calls[0][0]).not.toHaveProperty("env");
    expect(state.stop).toHaveBeenCalledOnce();
    expect(state.writeFiles.mock.calls[0][0][0]).toMatchObject({
      path: "/vercel/sandbox/media-transfer",
      mode: 0o600,
    });
  });
  it("rejects unconfigured authentication and snapshot", () => {
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("VERCEL_OIDC_TOKEN", "");
    expect(isSandboxDecodedMediaProbeAvailable({ snapshotId })).toBe(false);
    expect(() =>
      createSandboxDecodedMediaProbe({ snapshotId: "https://example.com" }),
    ).toThrow("unavailable");
  });
  it("never transfers input when the snapshot policy mismatches", async () => {
    state.runCommand
      .mockReset()
      .mockResolvedValue(command({ version: 1, policyId: "wrong" }));
    await expect(
      createSandboxDecodedMediaProbe({ snapshotId }).inspect(
        new Uint8Array([1]),
        "image/png",
      ),
    ).rejects.toThrow();
    expect(state.writeFiles).not.toHaveBeenCalled();
    expect(state.stop).toHaveBeenCalledOnce();
  });
  it.each([
    "transfer",
    "execution",
    "overflow",
    "malformed",
    "nonzero",
    "extra-key",
  ])("fails closed and stops after %s failure", async (failure) => {
    if (failure === "transfer")
      state.writeFiles.mockRejectedValue(new Error("provider secret"));
    if (failure === "execution")
      state.runCommand
        .mockReset()
        .mockResolvedValueOnce(command({ version: 1, policyId }))
        .mockRejectedValueOnce(new Error("provider secret"));
    if (["overflow", "malformed", "nonzero", "extra-key"].includes(failure)) {
      const data =
        failure === "overflow"
          ? "a".repeat(65537)
          : failure === "malformed"
            ? "{"
            : {
                version: 1,
                inspection: {
                  kind: "image",
                  mime: "image/png",
                  width: 16,
                  height: 16,
                  unexpected: true,
                },
              };
      state.runCommand
        .mockReset()
        .mockResolvedValueOnce(command({ version: 1, policyId }))
        .mockResolvedValueOnce(command(data, failure === "nonzero" ? 1 : 0));
    }
    await expect(
      createSandboxDecodedMediaProbe({ snapshotId }).inspect(
        new Uint8Array([1]),
        "image/png",
      ),
    ).rejects.toThrow("Media validation failed in disposable decoder.");
    expect(state.stop).toHaveBeenCalledOnce();
    expect(state.stop.mock.calls[0][0].signal).not.toBe(
      state.create.mock.calls[0][0].signal,
    );
  });

  it("aborts stalled command output at the host deadline and still stops independently", async () => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), ms);
      return controller.signal;
    });
    const stalled = {
      logs: ({ signal }: { signal: AbortSignal }) =>
        Object.assign(
          (async function* () {
            await new Promise((_, reject) =>
              signal.addEventListener(
                "abort",
                () => reject(new Error("deadline")),
                { once: true },
              ),
            );
            yield { stream: "stdout", data: "" };
          })(),
          { close: vi.fn() },
        ),
      wait: vi.fn(),
    };
    state.runCommand.mockReset().mockResolvedValue(stalled);
    const attempt = expect(
      createSandboxDecodedMediaProbe({ snapshotId }).inspect(
        new Uint8Array([1]),
        "image/png",
      ),
    ).rejects.toThrow("Media validation failed");
    await vi.advanceTimersByTimeAsync(45_000);
    await attempt;
    expect(state.stop).toHaveBeenCalledOnce();
    expect(state.stop.mock.calls[0][0].signal.aborted).toBe(false);
    vi.useRealTimers();
  });
  it("does not report successful cleanup if stop fails", async () => {
    state.stop.mockRejectedValue(new Error("provider secret"));
    await expect(
      createSandboxDecodedMediaProbe({ snapshotId }).inspect(
        new Uint8Array([1]),
        "image/png",
      ),
    ).rejects.toThrow("cleanup failed");
  });
});
