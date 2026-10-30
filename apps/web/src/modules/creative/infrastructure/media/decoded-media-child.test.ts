import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { runBoundedDecoderChild } from "./decoded-media-child";

afterEach(() => {
  vi.useRealTimers();
});
it.each(["success", "stdout", "stderr", "failure"])(
  "kills forked descendants after %s",
  async (mode) => {
    const directory = await mkdtemp(join(tmpdir(), "decoder-group-"));
    const output = join(directory, "survivor");
    const descendant = `setTimeout(()=>require('node:fs').writeFileSync(${JSON.stringify(output)},'survived'),200);setInterval(()=>{},1000)`;
    const script = `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:'ignore'}).unref();${mode === "stdout" || mode === "stderr" ? `process.${mode}.write('x'.repeat(65537),()=>process.exit(0));` : `process.exit(${mode === "failure" ? 1 : 0});`}`;
    try {
      const attempt = runBoundedDecoderChild(process.execPath, ["-e", script], {
        cwd: directory,
        env: process.env,
      });
      if (mode === "success")
        await expect(attempt).resolves.toEqual({ stdout: "" });
      else await expect(attempt).rejects.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 300));
      await expect(readFile(output)).rejects.toThrow();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
it("kills the process group at the fixed decoder deadline", async () => {
  vi.useFakeTimers();
  const attempt = expect(
    runBoundedDecoderChild(
      process.execPath,
      ["-e", "setInterval(()=>{},1000)"],
      { cwd: tmpdir(), env: process.env },
    ),
  ).rejects.toThrow("deadline");
  await vi.advanceTimersByTimeAsync(15_000);
  await attempt;
});
it("rejects missing launchers without exposing operating system errors", async () => {
  await expect(
    runBoundedDecoderChild("/missing/decoder-launcher", [], {
      cwd: tmpdir(),
      env: process.env,
    }),
  ).rejects.toThrow("Decoder launch failed.");
});
