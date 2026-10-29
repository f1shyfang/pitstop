import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { localStore, mediaTools } from "@repo/datasets-infrastructure";

const exec = promisify(execFile),
  root = await mkdtemp(join(tmpdir(), "dataset-media-smoke-"));
try {
  const path = join(root, "synthetic.mp4");
  await exec(
    "ffmpeg",
    [
      "-nostdin",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=320x240:rate=12:duration=2",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      path,
    ],
    { timeout: 60000 },
  );
  const storage = localStore(join(root, "private"));
  await storage.put("smoke/source", await readFile(path));
  const media = mediaTools(storage),
    metadata = await media.validate("smoke/source");
  assert.equal(metadata.width, 320);
  assert.equal(metadata.height, 240);
  assert.equal(metadata.sha256.length, 64);
  const result = await media.sample("smoke/source", "smoke/frames");
  assert.ok(result.frames.length >= 2 && result.frames.length <= 9);
  assert.equal(result.capped, false);
  for (const frame of result.frames) {
    assert.ok(
      frame.timestampMs >= 0 && frame.timestampMs <= metadata.durationMs,
    );
    assert.ok((await storage.size(frame.key)) > 0);
  }
  console.log(
    `Media smoke passed: decoded ${metadata.durationMs}ms, sampled ${result.frames.length} timestamped JPEG frames. No model calls.`,
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
