import { spawn } from "node:child_process";
import { MAX_OUTPUT, PROCESS_TIMEOUT_MS } from "./decoded-media-policy";

export function runBoundedDecoderChild(
  executable: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<{ stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      ...options,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let finished = false;
    const killGroup = () => {
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
      }
    };
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      try {
        killGroup();
      } catch {
        error = new Error("Decoder process cleanup failed.");
      }
      child.stdout.destroy();
      child.stderr.destroy();
      if (error) reject(error);
      else resolve({ stdout });
    };
    const deadline = setTimeout(
      () => finish(new Error("Decoder deadline exceeded.")),
      PROCESS_TIMEOUT_MS,
    );
    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > MAX_OUTPUT)
        finish(new Error("Decoder output exceeded limit."));
      else stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.byteLength;
      if (stderrBytes > MAX_OUTPUT)
        finish(new Error("Decoder output exceeded limit."));
    });
    child.on("error", () => finish(new Error("Decoder launch failed.")));
    child.on("close", (code) =>
      finish(code === 0 ? undefined : new Error("Decoder rejected media.")),
    );
  });
}
