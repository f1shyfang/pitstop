import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fixtureR2Transport } from "./fixture-r2-transport.mjs";

const hostname = `${"0".repeat(32)}.r2.cloudflarestorage.com`;
const bytes = Buffer.from("owned preview fixture");
const escapeError = /Controlled R2 bytes escaped owned fixture storage\./;

function fixture(t, aliasParent = false) {
  const directory = realpathSync(
    mkdtempSync(path.join(tmpdir(), "preview-r2-")),
  );
  const owner = path.join(directory, "owned");
  const producer = path.join(owner, "producer-fixtures");
  mkdirSync(producer, { recursive: true });
  const parent = aliasParent ? path.join(directory, "alias") : owner;
  if (aliasParent) symlinkSync(owner, parent, "dir");
  const manifest = path.join(parent, "objects.json");
  const previous = process.env.VERIFY_R2_OBJECTS_PATH;
  process.env.VERIFY_R2_OBJECTS_PATH = manifest;
  t.after(() => {
    if (previous === undefined) delete process.env.VERIFY_R2_OBJECTS_PATH;
    else process.env.VERIFY_R2_OBJECTS_PATH = previous;
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    directory,
    producer,
    parent,
    async read(filepath, method = "GET") {
      writeFileSync(
        manifest,
        JSON.stringify([
          {
            filepath,
            bucket: "fixture",
            objectKey: "video",
            workspaceId: "workspace",
            jobId: "job",
            writeAttemptKey: "attempt",
            byteSize: bytes.length,
            sha256: createHash("sha256").update(bytes).digest("hex"),
          },
        ]),
      );
      return fixtureR2Transport({ endpoint: `https://${hostname}` }).handle({
        hostname,
        method,
        path: "/fixture/video",
        headers: {},
      });
    },
  };
}

test("serves exact owned bytes through a symlinked manifest parent", async (t) => {
  const f = fixture(t, true);
  const filepath = path.join(f.parent, "producer-fixtures", "video.mp4");
  writeFileSync(filepath, bytes);
  for (const method of ["HEAD", "GET"]) {
    const { response } = await f.read(filepath, method);
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["content-length"], String(bytes.length));
    const chunks = [];
    for await (const chunk of response.body) chunks.push(chunk);
    assert.deepEqual(
      Buffer.concat(chunks),
      method === "HEAD" ? Buffer.alloc(0) : bytes,
    );
  }
});

for (const kind of [
  "outside file",
  "sibling prefix",
  "object symlink",
  "child directory symlink",
]) {
  test(`rejects ${kind} outside the owned fixture directory`, async (t) => {
    const f = fixture(t);
    const outside = path.join(f.directory, "outside.mp4");
    writeFileSync(outside, bytes);
    let filepath = outside;
    if (kind === "sibling prefix") {
      const sibling = `${f.producer}-escape`;
      mkdirSync(sibling);
      filepath = path.join(sibling, "video.mp4");
      writeFileSync(filepath, bytes);
    } else if (kind === "object symlink") {
      filepath = path.join(f.producer, "video.mp4");
      symlinkSync(outside, filepath);
    } else if (kind === "child directory symlink") {
      rmSync(f.producer, { recursive: true });
      symlinkSync(f.directory, f.producer, "dir");
      filepath = path.join(f.producer, "outside.mp4");
    }
    await assert.rejects(f.read(filepath), escapeError);
  });
}
