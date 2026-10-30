import { execFile, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { MediaProbePort } from "../../application/media-service";

const execFileAsync = promisify(execFile);

import {
  assertMediaInput,
  inspectDecodedMediaPolicy,
  MAX_OUTPUT,
  PROCESS_TIMEOUT_MS,
} from "./decoded-media-policy";

const SAFE_ENV = { PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C" };

function sandboxArgs(
  bwrapPath: string,
  program: string,
  args: string[],
  filename?: string,
) {
  return [
    "--unshare-net",
    "--unshare-pid",
    "--new-session",
    "--die-with-parent",
    "--clearenv",
    "--setenv",
    "PATH",
    SAFE_ENV.PATH,
    "--setenv",
    "LANG",
    "C",
    "--setenv",
    "LC_ALL",
    "C",
    "--ro-bind",
    "/usr",
    "/usr",
    "--ro-bind",
    "/lib",
    "/lib",
    "--ro-bind",
    "/lib64",
    "/lib64",
    "--ro-bind",
    "/bin",
    "/bin",
    "--dir",
    "/etc",
    "--ro-bind",
    "/etc/ld.so.cache",
    "/etc/ld.so.cache",
    "--ro-bind",
    "/etc/ImageMagick-6",
    "/etc/ImageMagick-6",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
    ...(filename ? ["--ro-bind", filename, "/input/media"] : []),
    "--",
    program,
    ...args,
  ];
}

function sandboxCanRun(
  config: { bwrapPath: string; prlimitPath: string },
  program: string,
  args: string[],
) {
  const result = spawnSync(
    config.prlimitPath,
    [
      "--cpu=2",
      "--as=1073741824",
      "--nproc=4",
      "--nofile=64",
      "--",
      config.bwrapPath,
      ...sandboxArgs(config.bwrapPath, program, args),
    ],
    {
      timeout: 3_000,
      stdio: "ignore",
      env: SAFE_ENV as unknown as NodeJS.ProcessEnv,
    },
  );
  return result.status === 0 && !result.error;
}

type ProbeConfig = {
  ffprobePath?: string;
  ffmpegPath?: string;
  identifyPath?: string;
  convertPath?: string;
  bwrapPath?: string;
  prlimitPath?: string;
};

function resolvedConfig(config: ProbeConfig) {
  const ffprobePath =
    config.ffprobePath ??
    process.env.CREATIVE_FFPROBE_PATH ??
    "/usr/bin/ffprobe";
  const ffmpegPath =
    config.ffmpegPath ?? process.env.CREATIVE_FFMPEG_PATH ?? "/usr/bin/ffmpeg";
  const identifyPath =
    config.identifyPath ??
    process.env.CREATIVE_IDENTIFY_PATH ??
    "/usr/bin/identify";
  const convertPath =
    config.convertPath ??
    process.env.CREATIVE_CONVERT_PATH ??
    "/usr/bin/convert";
  const bwrapPath =
    config.bwrapPath ?? process.env.CREATIVE_BWRAP_PATH ?? "/usr/bin/bwrap";
  const prlimitPath =
    config.prlimitPath ??
    process.env.CREATIVE_PRLIMIT_PATH ??
    "/usr/bin/prlimit";
  return {
    ffprobePath,
    ffmpegPath,
    identifyPath,
    convertPath,
    bwrapPath,
    prlimitPath,
  };
}

export function isDecodedMediaProbeAvailable(config: ProbeConfig = {}) {
  const paths = resolvedConfig(config);
  const sandbox = {
    bwrapPath: paths.bwrapPath,
    prlimitPath: paths.prlimitPath,
  };
  return (
    sandboxCanRun(sandbox, "/usr/bin/true", []) &&
    sandboxCanRun(sandbox, paths.ffprobePath, ["-version"]) &&
    sandboxCanRun(sandbox, paths.ffmpegPath, ["-version"]) &&
    sandboxCanRun(sandbox, paths.identifyPath, ["-version"]) &&
    sandboxCanRun(sandbox, paths.convertPath, ["-version"])
  );
}

export function createDecodedMediaProbe(
  config: ProbeConfig = {},
): MediaProbePort {
  const {
    ffprobePath,
    ffmpegPath,
    identifyPath,
    convertPath,
    bwrapPath,
    prlimitPath,
  } = resolvedConfig(config);
  if (
    !isDecodedMediaProbeAvailable({
      ffprobePath,
      ffmpegPath,
      identifyPath,
      convertPath,
      bwrapPath,
      prlimitPath,
    })
  )
    throw new Error(
      "Media validation requires working decoders in a network and process-isolated sandbox.",
    );
  const run = async (program: string, args: string[], filename: string) => {
    return execFileAsync(
      prlimitPath,
      [
        "--cpu=10",
        "--as=1073741824",
        "--nproc=2",
        "--nofile=64",
        "--fsize=268435456",
        "--",
        bwrapPath,
        ...sandboxArgs(bwrapPath, program, args, filename),
      ],
      {
        timeout: PROCESS_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT,
        windowsHide: true,
        env: SAFE_ENV as unknown as NodeJS.ProcessEnv,
      },
    );
  };

  return {
    async inspect(bytes, hintedMime) {
      if (!(bytes instanceof Uint8Array))
        throw new Error("Media input is invalid.");
      assertMediaInput(bytes.byteLength, hintedMime);
      const dir = await mkdtemp(join(tmpdir(), "creative-media-"));
      try {
        const path = join(dir, "media");
        await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
        const programs = {
          identify: identifyPath,
          convert: convertPath,
          ffprobe: ffprobePath,
          ffmpeg: ffmpegPath,
        };
        return await inspectDecodedMediaPolicy(
          bytes.byteLength,
          hintedMime,
          (program, args) => run(programs[program], args, path),
        );
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
