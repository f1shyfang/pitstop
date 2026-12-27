import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { fps, frames, render, seconds, validate } from "./render.mjs";

const template = JSON.parse(
  await readFile(new URL("./example.json", import.meta.url), "utf8"),
);

test("the three four-second scenes accept custom product copy", () => {
  const copy = structuredClone(template);
  copy.product = "Example tools";
  copy.slides[1].content = ["Open the workspace", "to see new releases."];
  copy.highlight = "new";
  assert.deepEqual(validate(copy), copy);
  assert.equal(seconds, 12);
  assert.equal(frames, 288);
  assert.equal(fps, 24);
});

test("a missing or stale highlight cannot silently point to other copy", () => {
  assert.throws(
    () => validate({ ...template, highlight: "Missing" }),
    /Highlight/,
  );
  assert.throws(
    () => validate({ ...template, highlight: template.slides[1].tab }),
    /Highlight/,
  );
});
test("rejects external asset fields, unexpected blocks and malformed scenes", () => {
  for (const copy of [
    null,
    { ...template, image: "https://example.invalid" },
    { ...template, slides: template.slides.slice(1) },
    { ...template, slides: [...template.slides, template.slides[0]] },
    { ...template, slides: [null, ...template.slides.slice(1)] },
  ])
    assert.throws(() => validate(copy));
});
test("bounds captions and rejects newlines, direction overrides, and missing text", () => {
  for (const line of [" ", 42, "text\nline", "text\u202e", "W".repeat(17)]) {
    const copy = structuredClone(template);
    copy.slides[2].title[0] = line;
    assert.throws(() => validate(copy));
  }
  const wrongLines = structuredClone(template);
  wrongLines.slides[1].body.push("third line");
  assert.throws(() => validate(wrongLines), /two lines/);
});
test("validates copy and file type before loading a browser", async () => {
  await assert.rejects(() => render({}, "unused.mp4"), /Unexpected fields/);
  await assert.rejects(() => render(template, "unused.txt"), /mp4/);
});
test("decoded movie has one silent 1080p stream and distinct scenes", {
  skip: !process.env.LAUNCH_MOVIE,
}, () => {
  const movie = resolve(process.env.LAUNCH_MOVIE);
  const { streams } = JSON.parse(
    execFileSync(
      "ffprobe",
      ["-v", "error", "-show_streams", "-of", "json", movie],
      { encoding: "utf8" },
    ),
  );
  assert.equal(streams.length, 1);
  const [track] = streams;
  assert.equal(track.codec_type, "video");
  assert.equal(track.codec_name, "h264");
  assert.equal(track.pix_fmt, "yuv420p");
  assert.equal(track.width, 1920);
  assert.equal(track.height, 1080);
  assert.equal(track.avg_frame_rate, "24/1");
  assert.equal(Number(track.duration), seconds);
  assert.equal(Number(track.nb_frames), frames);
  const data = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-xerror",
    "-threads",
    "1",
    "-filter_threads",
    "1",
    "-i",
    movie,
    "-vf",
    "select='eq(n,48)+eq(n,144)+eq(n,240)',scale=80:45,format=gray",
    "-fps_mode",
    "passthrough",
    "-threads",
    "1",
    "-f",
    "rawvideo",
    "pipe:1",
  ]);
  const pixels = 80 * 45;
  assert.equal(data.length, pixels * 3);
  for (const offset of [pixels, pixels * 2]) {
    let changed = 0;
    for (let i = 0; i < pixels; i++)
      if (Math.abs(data[offset + i] - data[offset - pixels + i]) > 20)
        changed++;
    assert.ok(changed > 120);
  }
});
