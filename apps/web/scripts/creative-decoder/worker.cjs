"use strict";

// src/modules/creative/infrastructure/media/decoded-media-worker.ts
var import_node_crypto = require("node:crypto");
var import_promises = require("node:fs/promises");

// src/modules/creative/infrastructure/media/decoded-media-child.ts
var import_node_child_process = require("node:child_process");

// src/modules/creative/infrastructure/media/decoded-media-policy.ts
var MAX_MEDIA_BYTES = 104857600;
var PROCESS_TIMEOUT_MS = 15e3;
var MAX_OUTPUT = 64 * 1024;
var CODEC_WHITELIST = "h264,hevc,mpeg4,mjpeg,aac,mp3,mp3float,alac,ac3,opus,vorbis,pcm_s16le,pcm_s24le,pcm_f32le";
var MEDIA_MIMES = [
  "image/png",
  "image/webp",
  "image/jpeg",
  "video/quicktime",
  "video/mp4",
  "audio/mpeg",
  "audio/mp4",
  "audio/wav",
  "audio/ogg",
  "audio/webm"
];
function assertMediaInput(byteLength, hintedMime) {
  if (!Number.isSafeInteger(byteLength) || byteLength < 1 || byteLength > MAX_MEDIA_BYTES || !MEDIA_MIMES.includes(hintedMime))
    throw new Error("Media input is invalid.");
}
function assertSafeInspection(value) {
  if (typeof value.width !== "number" || typeof value.height !== "number" || !Number.isSafeInteger(value.width) || !Number.isSafeInteger(value.height) || value.width < 1 || value.height < 1 || value.width > 8192 || value.height > 8192 || value.width * value.height > 4e7)
    throw new Error(
      "Media dimensions are invalid or exceed the processing limit."
    );
  if (value.durationMs !== void 0 && (!Number.isSafeInteger(value.durationMs) || value.durationMs < 1 || value.durationMs > 6e5))
    throw new Error(
      "Media duration is invalid or exceeds the processing limit."
    );
}
async function inspectDecodedMediaPolicy(byteLength, hintedMime, run) {
  assertMediaInput(byteLength, hintedMime);
  if (hintedMime.startsWith("image/")) {
    const coder = hintedMime === "image/png" ? "PNG" : hintedMime === "image/webp" ? "WEBP" : "JPEG";
    const { stdout: stdout2 } = await run("identify", [
      "-limit",
      "memory",
      "64MiB",
      "-limit",
      "map",
      "128MiB",
      "-limit",
      "disk",
      "256MiB",
      "-limit",
      "time",
      "10",
      "-limit",
      "thread",
      "1",
      "-format",
      "%m %w %h",
      `${coder}:/input/media`
    ]);
    const [format2, widthText, heightText] = stdout2.trim().split(/\s+/);
    const mimeByFormat = {
      JPEG: "image/jpeg",
      PNG: "image/png",
      WEBP: "image/webp"
    };
    const mime = format2 ? mimeByFormat[format2.toUpperCase()] : void 0;
    if (!mime || mime !== hintedMime)
      throw new Error("Image container does not match its media type.");
    const result2 = {
      kind: "image",
      mime,
      width: Number(widthText),
      height: Number(heightText)
    };
    assertSafeInspection(result2);
    await run("convert", [
      "-limit",
      "memory",
      "64MiB",
      "-limit",
      "map",
      "128MiB",
      "-limit",
      "disk",
      "256MiB",
      "-limit",
      "time",
      "10",
      "-limit",
      "thread",
      "1",
      `${coder}:/input/media`,
      "-alpha",
      "off",
      "-depth",
      "8",
      "null:"
    ]);
    return result2;
  }
  const common = [
    "-protocol_whitelist",
    "file",
    "-format_whitelist",
    "mov,mp4,m4a,3gp,3g2,mj2,mp3,wav,ogg,webm,matroska",
    "-codec_whitelist",
    CODEC_WHITELIST
  ];
  const { stdout } = await run("ffprobe", [
    "-v",
    "error",
    ...common,
    "-show_entries",
    "format=format_name,duration:stream=codec_type,codec_name,width,height",
    "-of",
    "json",
    "/input/media"
  ]);
  const result = JSON.parse(stdout);
  const format = result.format?.format_name ?? "";
  const streams = result.streams ?? [];
  const audioStreams = streams.filter(
    (stream2) => stream2.codec_type === "audio"
  );
  const videoStreams = streams.filter(
    (stream2) => stream2.codec_type === "video"
  );
  const isAudio = hintedMime.startsWith("audio/");
  if (isAudio && (audioStreams.length !== 1 || videoStreams.length !== 0 || streams.some((stream2) => stream2.codec_type !== "audio")))
    throw new Error(
      "Pronunciation files must contain one audio stream and no video stream."
    );
  if (!isAudio && (videoStreams.length !== 1 || streams.some(
    (stream2) => !["video", "audio"].includes(stream2.codec_type ?? "")
  )))
    throw new Error("Video container has unsupported streams.");
  const stream = isAudio ? audioStreams[0] : videoStreams[0];
  if (!stream)
    throw new Error("Media contains no expected audio/video stream.");
  const codecsAllowed = {
    "audio/mpeg": ["mp3"],
    "audio/mp4": ["aac"],
    "audio/wav": ["pcm_s16le", "pcm_s24le", "pcm_f32le"],
    "audio/ogg": ["opus", "vorbis"],
    "audio/webm": ["opus", "vorbis"],
    "video/mp4": ["h264", "hevc", "mpeg4", "mjpeg"],
    "video/quicktime": ["h264", "hevc", "mpeg4", "mjpeg"]
  };
  if (!codecsAllowed[hintedMime]?.includes(stream.codec_name ?? ""))
    throw new Error("Media codec is not supported.");
  if (isAudio && hintedMime === "audio/mpeg" && !format.includes("mp3"))
    throw new Error("Audio container does not match its media type.");
  if (isAudio && hintedMime === "audio/wav" && !format.includes("wav"))
    throw new Error("Audio container does not match its media type.");
  if (isAudio && hintedMime === "audio/ogg" && !format.includes("ogg"))
    throw new Error("Audio container does not match its media type.");
  if (isAudio && hintedMime === "audio/webm" && !format.includes("matroska") && !format.includes("webm"))
    throw new Error("Audio container does not match its media type.");
  if (isAudio && hintedMime === "audio/mp4" && !format.includes("mov"))
    throw new Error("Audio container does not match its media type.");
  if (!isAudio && !format.split(",").some((name) => ["mov", "mp4"].includes(name)))
    throw new Error("Video container does not match its media type.");
  const durationMs = Math.round(Number(result.format?.duration) * 1e3);
  const value = {
    kind: isAudio ? "audio" : "video",
    mime: hintedMime,
    ...isAudio ? {} : { width: stream.width, height: stream.height },
    durationMs
  };
  if (isAudio) {
    if (!Number.isSafeInteger(durationMs) || durationMs < 1 || durationMs > 6e4)
      throw new Error("Audio duration must be 60 seconds or less.");
  } else assertSafeInspection(value);
  await run("ffmpeg", [
    "-nostdin",
    "-v",
    "error",
    "-xerror",
    "-threads",
    "1",
    "-filter_threads",
    "1",
    "-filter_complex_threads",
    "1",
    ...common,
    "-i",
    "/input/media",
    ...isAudio ? ["-map", "0:a:0"] : ["-map", "0:v:0", "-map", "0:a?"],
    "-threads",
    "1",
    "-f",
    "null",
    "-"
  ]);
  return value;
}

// src/modules/creative/infrastructure/media/decoded-media-child.ts
function runBoundedDecoderChild(executable, args, options) {
  return new Promise((resolve, reject) => {
    const child = (0, import_node_child_process.spawn)(executable, args, {
      ...options,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"]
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
          if (error.code !== "ESRCH") throw error;
        }
      }
    };
    const finish = (error) => {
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
      PROCESS_TIMEOUT_MS
    );
    child.stdout.on("data", (chunk) => {
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > MAX_OUTPUT)
        finish(new Error("Decoder output exceeded limit."));
      else stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderrBytes += chunk.byteLength;
      if (stderrBytes > MAX_OUTPUT)
        finish(new Error("Decoder output exceeded limit."));
    });
    child.on("error", () => finish(new Error("Decoder launch failed.")));
    child.on(
      "close",
      (code) => finish(code === 0 ? void 0 : new Error("Decoder rejected media."))
    );
  });
}

// src/modules/creative/infrastructure/media/decoded-media-worker.ts
var ROOT = "/opt/creative-decoder";
var SAFE_ENV = {
  PATH: "/usr/bin:/bin",
  LANG: "C",
  LC_ALL: "C",
  HOME: "/nonexistent",
  MAGICK_THREAD_LIMIT: "1"
};
async function immutable(path, mode) {
  const file = await (0, import_promises.lstat)(path);
  if (file.isSymbolicLink() || file.uid !== 0 || file.gid !== 0 || (file.mode & 4095) !== mode)
    throw new Error("Untrusted installation");
  return file;
}
async function verify(expected) {
  if (!/^[a-f0-9]{64}$/.test(expected) || process.getuid?.() !== 0)
    throw new Error("Invalid controller");
  await immutable("/opt", 493);
  await immutable(ROOT, 493);
  await immutable(`${ROOT}/manifest.json`, 292);
  const manifest = JSON.parse(await (0, import_promises.readFile)(`${ROOT}/manifest.json`, "utf8"));
  if (manifest.policyId !== expected) throw new Error("Policy mismatch");
  const policyHash = (0, import_node_crypto.createHash)("sha256");
  for (const name of ["worker.cjs", "launcher.c"])
    policyHash.update(await (0, import_promises.readFile)(`${ROOT}/${name}`));
  if (policyHash.digest("hex") !== expected)
    throw new Error("Policy artifact mismatch");
  for (const [name, digest] of Object.entries(manifest.files)) {
    if (!["worker.cjs", "launcher", "launcher.c"].includes(name) || typeof digest !== "string")
      throw new Error("Invalid manifest");
    const file = await immutable(
      `${ROOT}/${name}`,
      name === "launcher" ? 365 : 292
    );
    if (!file.isFile() || (0, import_node_crypto.createHash)("sha256").update(await (0, import_promises.readFile)(`${ROOT}/${name}`)).digest("hex") !== digest)
      throw new Error("Artifact mismatch");
  }
  if (Object.keys(manifest.files).sort().join(",") !== "launcher,launcher.c,worker.cjs")
    throw new Error("Incomplete manifest");
}
async function main() {
  const [mode, expected, mime] = process.argv.slice(2);
  await verify(expected ?? "");
  if (mode === "--attest" && process.argv.length === 4) {
    process.stdout.write(JSON.stringify({ version: 1, policyId: expected }));
    return;
  }
  if (mode !== "--inspect" || process.argv.length !== 5)
    throw new Error("Invalid command");
  const directory = await immutable("/input", 493);
  if (!directory.isDirectory()) throw new Error("Invalid input directory");
  const transfer = await (0, import_promises.lstat)("/vercel/sandbox/media-transfer");
  if (!transfer.isFile() || transfer.isSymbolicLink())
    throw new Error("Invalid transfer");
  assertMediaInput(transfer.size, mime ?? "");
  await (0, import_promises.rename)("/vercel/sandbox/media-transfer", "/input/media");
  await (0, import_promises.chown)("/input/media", 0, 0);
  await (0, import_promises.chmod)("/input/media", 292);
  const input = await immutable("/input/media", 292);
  const inspection = await inspectDecodedMediaPolicy(
    input.size,
    mime ?? "",
    async (program, args) => {
      const result = await runBoundedDecoderChild(
        "/usr/bin/setpriv",
        [
          "--reuid=1001",
          "--regid=1001",
          "--clear-groups",
          "--inh-caps=-all",
          "--ambient-caps=-all",
          "--bounding-set=-all",
          "--no-new-privs",
          "--",
          "/usr/bin/prlimit",
          "--cpu=10",
          "--as=1073741824",
          "--nproc=9",
          "--nofile=64",
          "--fsize=268435456",
          "--",
          `${ROOT}/launcher`,
          `/usr/bin/${program}`,
          ...args
        ],
        {
          env: SAFE_ENV,
          cwd: "/tmp/creative-decoder"
        }
      );
      return { stdout: result.stdout };
    }
  );
  process.stdout.write(JSON.stringify({ version: 1, inspection }));
}
main().catch(() => {
  process.stdout.write('{"version":1,"error":"MEDIA_REJECTED"}');
  process.exitCode = 1;
});
