import { spawn } from "node:child_process";
import { once } from "node:events";
import { link, mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setup } from "./scene.mjs";

export const fps = 24;
export const seconds = 12;
export const frames = fps * seconds;

function field(value, max) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value !== value.trim() ||
    value.length > max ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
  )
    throw new Error("Use a short, single line of plain text.");
}
function keys(value, names) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== names.split(" ").length ||
    !names.split(" ").every((key) => Object.hasOwn(value, key))
  )
    throw new Error("Unexpected fields in launch copy.");
}
export function validate(copy) {
  keys(copy, "highlight product slides");
  field(copy.product, 22);
  field(copy.highlight, 16);
  if (!Array.isArray(copy.slides) || copy.slides.length !== 3)
    throw new Error("Supply three slides.");
  for (const slide of copy.slides) {
    keys(slide, "body content note tab title");
    field(slide.tab, 18);
    for (const [name, max] of Object.entries({
      title: 16,
      body: 36,
      content: 24,
      note: 28,
    })) {
      const lines = slide[name];
      if (!Array.isArray(lines) || lines.length !== 2)
        throw new Error("Supply two lines for each text block.");
      for (const line of lines) field(line, max);
    }
  }
  if (!copy.slides[1].content[1].includes(copy.highlight))
    throw new Error(
      "Highlight must occur in the second line of the middle card.",
    );
  return copy;
}

export async function render(copy, output) {
  validate(copy);
  if (!output?.endsWith(".mp4")) throw new Error("Choose a new .mp4 file.");
  const require = createRequire(
    resolve(
      process.env.PLAYWRIGHT_ROOT || ".slowlane/e2e-tools",
      "package.json",
    ),
  );
  const { chromium } = require("@playwright/test");
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
    args: [
      "--disable-background-networking",
      "--disable-gpu",
      "--renderer-process-limit=1",
    ],
  });
  try {
    const page = await browser.newPage({
      offline: true,
      serviceWorkers: "block",
    });
    await page.route("**/*", (route) => route.abort());
    await page.setContent(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'"><canvas width="1920" height="1080"></canvas>`,
    );
    await page.evaluate(setup, { copy, fps });
    const temporary = await mkdtemp(resolve(dirname(output), ".launch-"));
    const movie = resolve(temporary, "preview.mp4");
    try {
      const encoder = spawn(
        "ffmpeg",
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-nostdin",
          "-n",
          "-threads",
          "1",
          "-filter_threads",
          "1",
          "-f",
          "image2pipe",
          "-framerate",
          String(fps),
          "-c:v",
          "png",
          "-i",
          "pipe:0",
          "-an",
          "-c:v",
          "libx264",
          "-threads",
          "1",
          "-preset",
          "veryfast",
          "-crf",
          "16",
          "-pix_fmt",
          "yuv420p",
          "-movflags",
          "+faststart",
          movie,
        ],
        { stdio: ["pipe", "ignore", "inherit"] },
      );
      const closed = once(encoder, "close").catch(() => [-1]);
      encoder.stdin.on("error", () => {});
      try {
        for (let i = 0; i < frames; i++) {
          const png = await page.evaluate(
            (frame) => window.drawLaunch(frame),
            i,
          );
          const bytes = Buffer.from(png.split(",")[1], "base64");
          await new Promise((done, fail) =>
            encoder.stdin.write(bytes, (err) => (err ? fail(err) : done())),
          );
        }
      } finally {
        encoder.stdin.end();
        await closed;
      }
      const [code] = await closed;
      if (code !== 0)
        throw new Error(
          "FFmpeg failed. Check the output path and codec availability.",
        );
      await link(movie, resolve(output));
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  } finally {
    await browser.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const [, , input, output] = process.argv;
    if (!input || !output)
      throw new Error("Usage: node render.mjs copy.json new-file.mp4");
    const raw = await readFile(input, "utf8");
    await render(JSON.parse(raw), output);
  } catch (error) {
    console.error(
      error instanceof SyntaxError ? "Invalid launch JSON." : error.message,
    );
    process.exitCode = 1;
  }
}
