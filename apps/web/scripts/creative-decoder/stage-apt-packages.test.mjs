import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  diagnosticRecord,
  fetchVerifiedArtifact,
  matchSignedMetadata,
  normalizePackageUrl,
  parseAptStanzas,
  parsePrintUris,
  preflightPackageUris,
} from "./stage-apt-packages.mjs";

let temporaryDirectory;
afterEach(async () => {
  if (temporaryDirectory)
    await rm(temporaryDirectory, { recursive: true, force: true });
  temporaryDirectory = undefined;
});

describe("APT artifact staging", () => {
  it("parses bounded apt print-uris and rejects unexpected output", () => {
    const items = parsePrintUris(
      "'https://archive.ubuntu.com/ubuntu/pool/main/a/a_1_amd64.deb' a_1_amd64.deb 123 MD5Sum:0123456789abcdef0123456789abcdef\n",
    );
    expect(items).toEqual([
      {
        uri: "https://archive.ubuntu.com/ubuntu/pool/main/a/a_1_amd64.deb",
        destination: "a_1_amd64.deb",
        size: 123,
      },
    ]);
    expect(() => parsePrintUris("unexpected apt output")).toThrow();
    expect(
      parsePrintUris(
        `'https://archive.ubuntu.com/ubuntu/pool/main/b/b_1_amd64.deb' b_1_amd64.deb 123 SHA256:${"a".repeat(64)}\n`,
      ),
    ).toHaveLength(1);
  });

  it("keeps staging diagnostics to stable stage codes and bounded item indexes", () => {
    expect(
      diagnosticRecord(
        { stage: "fetch-verify-stage", itemIndex: 3, itemCount: 12 },
        "apt-package-fetch-network-failed",
      ),
    ).toEqual({
      phase: "apt-package-staging-failed",
      stage: "fetch-verify-stage",
      code: "apt-package-fetch-network-failed",
      itemIndex: 3,
      itemCount: 12,
    });
    expect(
      diagnosticRecord(
        { stage: "fetch-verify-stage", url: "https://secret.invalid/token" },
        "apt-package-fetch-network-failed",
      ),
    ).not.toHaveProperty("url");
  });

  it("changes only encoded plus and requires an approved HTTPS Ubuntu pool URL", () => {
    expect(
      normalizePackageUrl(
        "https://archive.ubuntu.com/ubuntu/pool/main/g/gdk/lib_1%2bdfsg_4%3a15_amd64.deb",
      ).pathname,
    ).toBe("/ubuntu/pool/main/g/gdk/lib_1+dfsg_4%3a15_amd64.deb");
    expect(() =>
      normalizePackageUrl("http://archive.ubuntu.com/ubuntu/pool/main/a.deb"),
    ).toThrow();
    expect(() =>
      normalizePackageUrl("https://evil.example/ubuntu/pool/a.deb"),
    ).toThrow();
    expect(() =>
      normalizePackageUrl("https://archive.ubuntu.com/ubuntu/dists/a.deb"),
    ).toThrow();
    expect(() =>
      normalizePackageUrl(
        "https://ports.ubuntu.com/ubuntu-ports/pool/main/a/a_1_arm64.deb",
      ),
    ).toThrowError(
      expect.objectContaining({
        stageCode: "apt-package-url-pool-prefix-not-approved",
      }),
    );
    expect(() =>
      normalizePackageUrl(
        "https://archive.ubuntu.com/ubuntu/pool/main/a/a_%2b%7f1_amd64.deb",
      ),
    ).toThrowError(
      expect.objectContaining({
        stageCode: "apt-package-url-percent-escape-7f",
      }),
    );
  });

  it("preflights every URI before returning the package closure", () => {
    const validFirst =
      "'https://archive.ubuntu.com/ubuntu/pool/main/a/a_1_amd64.deb' a_1_amd64.deb 123 MD5Sum:0123456789abcdef0123456789abcdef";
    const invalidSecond =
      "'https://archive.ubuntu.com/ubuntu/pool/main/b/b_%7f1_amd64.deb' b_~1_amd64.deb 123 MD5Sum:0123456789abcdef0123456789abcdef";
    expect(() =>
      preflightPackageUris(`${validFirst}\n${invalidSecond}\n`),
    ).toThrowError(
      expect.objectContaining({
        stageCode: "apt-package-url-percent-escape-7f",
        itemIndex: 2,
        itemCount: 2,
      }),
    );
    expect(
      preflightPackageUris(`${validFirst}\n`).map(
        ({ destination }) => destination,
      ),
    ).toEqual(["a_1_amd64.deb"]);
  });

  it("requires one matching signed apt-cache SHA256 and size record", () => {
    const metadata = `Package: libgdk-pixbuf2.0-common\nVersion: 2.44.5+dfsg-4ubuntu1\nArchitecture: all\nFilename: pool/main/g/gdk-pixbuf/libgdk-pixbuf2.0-common_2.44.5+dfsg-4ubuntu1_all.deb\nSize: 5754\nSHA256: ${"a".repeat(64)}\n`;
    expect(parseAptStanzas(metadata)).toHaveLength(1);
    expect(
      matchSignedMetadata(
        "https://archive.ubuntu.com/ubuntu/pool/main/g/gdk-pixbuf/libgdk-pixbuf2.0-common_2.44.5%2bdfsg-4ubuntu1_all.deb",
        "libgdk-pixbuf2.0-common_2.44.5+dfsg-4ubuntu1_all.deb",
        5754,
        metadata,
      ),
    ).toEqual({ sha256: "a".repeat(64), size: 5754 });
    expect(() =>
      matchSignedMetadata(
        "https://archive.ubuntu.com/ubuntu/pool/main/g/gdk-pixbuf/libgdk-pixbuf2.0-common_2.44.5%2bdfsg-4ubuntu1_all.deb",
        "libgdk-pixbuf2.0-common_2.44.5+dfsg-4ubuntu1_all.deb",
        5753,
        metadata,
      ),
    ).toThrow();
  });

  it("preserves APT-quoted tildes while matching signed filenames and hashes", () => {
    const metadata = `Package: example\nVersion: 1~rc1\nArchitecture: amd64\nFilename: pool/main/e/example/example_1~rc1_amd64.deb\nSize: 17\nSHA256: ${"c".repeat(64)}\n`;
    expect(
      normalizePackageUrl(
        "https://archive.ubuntu.com/ubuntu/pool/main/e/example/example_1%7erc1_amd64.deb",
      ).pathname,
    ).toBe("/ubuntu/pool/main/e/example/example_1%7erc1_amd64.deb");
    expect(
      matchSignedMetadata(
        "https://archive.ubuntu.com/ubuntu/pool/main/e/example/example_1%7erc1_amd64.deb",
        "example_1~rc1_amd64.deb",
        17,
        metadata,
      ),
    ).toEqual({ sha256: "c".repeat(64), size: 17 });
  });

  it("matches an epochless remote filename to the signed version and epochful cache filename", () => {
    const metadata = `Package: ffmpeg\nVersion: 7:8.0.1-3ubuntu2\nArchitecture: amd64\nFilename: pool/main/f/ffmpeg/ffmpeg_8.0.1-3ubuntu2_amd64.deb\nSize: 11\nSHA256: ${"b".repeat(64)}\n`;
    for (const destination of [
      "ffmpeg_7%3a8.0.1-3ubuntu2_amd64.deb",
      "ffmpeg_8.0.1-3ubuntu2_amd64.deb",
    ]) {
      expect(
        matchSignedMetadata(
          "https://archive.ubuntu.com/ubuntu/pool/main/f/ffmpeg/ffmpeg_8.0.1-3ubuntu2_amd64.deb",
          destination,
          11,
          metadata,
        ),
      ).toEqual({ sha256: "b".repeat(64), size: 11 });
    }
  });

  it("stages only bytes matching the signed SHA256 and exact size", async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), "decoder-apt-stage-"));
    const bytes = Buffer.from("verified package bytes");
    const digest = createHash("sha256").update(bytes).digest("hex");
    const item = {
      uri: "https://archive.ubuntu.com/ubuntu/pool/main/a/a_1_amd64.deb",
      destination: "a_1_amd64.deb",
      size: bytes.length,
    };
    const response = (payload) =>
      new Response(payload, {
        status: 200,
        headers: { "content-length": String(payload.length) },
      });
    await fetchVerifiedArtifact({
      item,
      metadata: { sha256: digest, size: bytes.length },
      fetchImpl: async (_url, options) => {
        expect(options.redirect).toBe("error");
        return response(bytes);
      },
      cacheDirectory: temporaryDirectory,
    });
    expect(await readFile(join(temporaryDirectory, item.destination))).toEqual(
      bytes,
    );
    await expect(
      fetchVerifiedArtifact({
        item: { ...item, destination: "bad_1_amd64.deb" },
        metadata: { sha256: "0".repeat(64), size: bytes.length },
        fetchImpl: async () => response(bytes),
        cacheDirectory: temporaryDirectory,
      }),
    ).rejects.toThrow();
  });
});
