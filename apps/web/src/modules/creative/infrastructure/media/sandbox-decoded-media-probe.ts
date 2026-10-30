import type { Command } from "@vercel/sandbox";
import { Sandbox } from "@vercel/sandbox";
import type {
  MediaInspection,
  MediaProbePort,
} from "../../application/media-service";
import { assertMediaInput, MAX_OUTPUT } from "./decoded-media-policy";
import { policyId } from "./decoded-media-policy-id.json";

const VM_TIMEOUT = 45_000;
const WORKER = "/opt/creative-decoder/worker.cjs";
type ProbeConfig = { snapshotId: string };
function validSnapshot(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,160}$/.test(value);
}
export function isSandboxDecodedMediaProbeAvailable(config: ProbeConfig) {
  return (
    validSnapshot(config.snapshotId) &&
    typeof Sandbox.create === "function" &&
    (process.env.VERCEL === "1" || Boolean(process.env.VERCEL_OIDC_TOKEN))
  );
}
async function result(command: Command, signal: AbortSignal) {
  let output = "";
  let total = 0;
  const logs = command.logs({ signal });
  try {
    for await (const log of logs) {
      total += Buffer.byteLength(log.data);
      if (total > MAX_OUTPUT || log.stream !== "stdout")
        throw new Error("Invalid decoder output");
      output += log.data;
    }
  } finally {
    logs.close();
  }
  const finished = await command.wait({ signal });
  if (finished.exitCode !== 0) throw new Error("Decoder rejected media");
  return JSON.parse(output) as unknown;
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid decoder result");
  return value as Record<string, unknown>;
}
function exactKeys(value: Record<string, unknown>, keys: string[]) {
  if (Object.keys(value).sort().join(",") !== keys.sort().join(","))
    throw new Error("Invalid decoder result");
}
function inspection(value: unknown, mime: string): MediaInspection {
  const response = object(value);
  exactKeys(response, ["version", "inspection"]);
  if (response.version !== 1) throw new Error("Invalid decoder version");
  const item = object(response.inspection);
  const kind = mime.startsWith("image/")
    ? "image"
    : mime.startsWith("audio/")
      ? "audio"
      : "video";
  exactKeys(
    item,
    kind === "audio"
      ? ["kind", "mime", "durationMs"]
      : kind === "image"
        ? ["kind", "mime", "width", "height"]
        : ["kind", "mime", "width", "height", "durationMs"],
  );
  if (item.kind !== kind || item.mime !== mime)
    throw new Error("Invalid decoder media type");
  if (kind !== "audio") {
    const { width, height } = item;
    if (
      typeof width !== "number" ||
      typeof height !== "number" ||
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      width < 1 ||
      height < 1 ||
      width > 8192 ||
      height > 8192 ||
      width * height > 40_000_000
    )
      throw new Error("Invalid decoder dimensions");
  }
  if (
    kind !== "image" &&
    (typeof item.durationMs !== "number" ||
      !Number.isSafeInteger(item.durationMs) ||
      item.durationMs < 1 ||
      item.durationMs > (kind === "audio" ? 60_000 : 600_000))
  )
    throw new Error("Invalid decoder duration");
  return item as MediaInspection;
}
export function createSandboxDecodedMediaProbe(
  config: ProbeConfig,
): MediaProbePort {
  if (!isSandboxDecodedMediaProbeAvailable(config))
    throw new Error("Disposable media decoder is unavailable.");
  const snapshotId = config.snapshotId;
  return {
    async inspect(bytes, hintedMime) {
      if (!(bytes instanceof Uint8Array))
        throw new Error("Media input is invalid.");
      assertMediaInput(bytes.byteLength, hintedMime);
      let sandbox: Sandbox | undefined;
      let value: MediaInspection | undefined;
      let cleanupFailed = false;
      const signal = AbortSignal.timeout(VM_TIMEOUT);
      try {
        sandbox = await Sandbox.create({
          source: { type: "snapshot", snapshotId },
          networkPolicy: "deny-all",
          persistent: false,
          resources: { vcpus: 1 },
          timeout: VM_TIMEOUT,
          ports: [],
          signal,
        });
        const attest = await sandbox.runCommand({
          cmd: "/usr/local/bin/node",
          args: [WORKER, "--attest", policyId],
          sudo: true,
          detached: true,
          timeoutMs: 5_000,
          signal,
        });
        const verified = object(await result(attest, signal));
        exactKeys(verified, ["version", "policyId"]);
        if (verified.version !== 1 || verified.policyId !== policyId)
          throw new Error("Decoder policy mismatch");
        await sandbox.writeFiles(
          [
            {
              path: "/vercel/sandbox/media-transfer",
              content: bytes,
              mode: 0o600,
            },
          ],
          { signal },
        );
        const command = await sandbox.runCommand({
          cmd: "/usr/local/bin/node",
          args: [WORKER, "--inspect", policyId, hintedMime],
          sudo: true,
          detached: true,
          timeoutMs: 32_000,
          signal,
        });
        value = inspection(await result(command, signal), hintedMime);
      } catch {
        value = undefined;
      } finally {
        if (sandbox) {
          try {
            await sandbox.stop({ signal: AbortSignal.timeout(5_000) });
          } catch {
            cleanupFailed = true;
          }
        }
      }
      if (cleanupFailed)
        throw new Error("Disposable media decoder cleanup failed.");
      if (!value)
        throw new Error("Media validation failed in disposable decoder.");
      return value;
    },
  };
}
