import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { DatasetError, type Frame } from "@repo/datasets";
import { z } from "zod";
import type { ObjectStore } from "./storage";

const exec = promisify(execFile);
export interface Media {
  validate(
    key: string,
    signal?: AbortSignal,
  ): Promise<{
    sha256: string;
    durationMs: number;
    width: number;
    height: number;
  }>;
  sample(
    key: string,
    prefix: string,
    signal?: AbortSignal,
  ): Promise<{ frames: Frame[]; capped: boolean }>;
}
export function mediaTools(storage: ObjectStore): Media {
  async function local<T>(
    key: string,
    fn: (path: string, dir: string) => Promise<T>,
  ) {
    const dir = await mkdtemp(join(tmpdir(), "dataset-"));
    try {
      const path = join(dir, "input");
      await pipeline(
        Readable.fromWeb((await storage.stream(key)) as never),
        createWriteStream(path),
      );
      return await fn(path, dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  return {
    validate: (key, signal) =>
      local(key, async (path) => {
        const { stdout } = await exec(
          "ffprobe",
          ["-v", "error", "-show_format", "-show_streams", "-of", "json", path],
          { timeout: 60000, maxBuffer: 1024 * 1024, signal },
        );
        const probe = JSON.parse(stdout);
        const stream = probe.streams.find(
          (s: { codec_type: string }) => s.codec_type === "video",
        );
        const duration = Number(probe.format.duration);
        if (
          !stream ||
          !Number.isFinite(duration) ||
          duration <= 0 ||
          duration > 1800 ||
          stream.width > 3840 ||
          stream.height > 2160 ||
          !String(probe.format.format_name)
            .split(",")
            .some((n: string) => ["mov", "mp4"].includes(n))
        )
          throw new DatasetError(
            "INVALID_MEDIA",
            422,
            "Expected decodable MP4/MOV, at most 30 minutes and 3840×2160.",
          );
        await exec(
          "ffmpeg",
          [
            "-nostdin",
            "-v",
            "error",
            "-threads",
            "1",
            "-i",
            path,
            "-t",
            "1",
            "-f",
            "null",
            "-",
          ],
          { timeout: 60000, maxBuffer: 1024 * 1024, signal },
        );
        const hash = createHash("sha256");
        const reader = (await storage.stream(key)).getReader();
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          hash.update(part.value);
        }
        return {
          sha256: hash.digest("hex"),
          durationMs: Math.round(duration * 1000),
          width: stream.width,
          height: stream.height,
        };
      }),
    sample: (key, prefix, signal) =>
      local(key, async (path, dir) => {
        const output = join(dir, "frames");
        const { stdout } = await exec(
          "python3",
          [
            fileURLToPath(new URL("./media.py", import.meta.url)),
            path,
            output,
            "7200",
          ],
          { timeout: 30 * 60 * 1000, maxBuffer: 4 * 1024 * 1024, signal },
        );
        const parsed = z
          .object({
            frames: z
              .array(
                z.object({
                  id: z.string().regex(/^f\d{6}$/),
                  timestampMs: z.number().int().nonnegative(),
                  filename: z.string().regex(/^frame-\d{6}\.jpg$/),
                }),
              )
              .max(7200),
            capped: z.boolean(),
          })
          .parse(JSON.parse(stdout));
        const frames: Frame[] = [];
        for (const f of parsed.frames) {
          const key = `${prefix}/${f.filename}`;
          await storage.put(
            key,
            await readFile(join(output, f.filename)),
            "image/jpeg",
          );
          frames.push({ id: f.id, key, timestampMs: f.timestampMs });
        }
        return { frames, capped: parsed.capped };
      }),
  };
}
