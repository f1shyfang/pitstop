import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createSingleImageTrainingArchive } from "./persona-training-dataset";

describe("single-image persona training archive", () => {
  it("creates a stable, uncompressed archive containing only the approved base image", () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0x01]);
    const first = createSingleImageTrainingArchive({
      bytes,
      mime: "image/jpeg",
    });
    const second = createSingleImageTrainingArchive({
      bytes: bytes.slice(),
      mime: "image/jpeg",
    });
    const view = new DataView(first.buffer, first.byteOffset, first.byteLength);
    expect(first).toEqual(second);
    // A restart after a deployment must reproduce the previously approved ZIP.
    expect(createHash("sha256").update(second).digest("hex")).toBe(
      "89588ec1de8a7dc89fb3a3453ea8795dfe59aa1525292354a57f22db27710547",
    );
    expect(view.getUint16(8, true)).toBe(0); // Stored without compression.
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    const nameLength = view.getUint16(26, true);
    expect(new TextDecoder().decode(first.slice(30, 30 + nameLength))).toBe(
      "base.jpg",
    );
    expect(
      first.slice(30 + nameLength, 30 + nameLength + bytes.length),
    ).toEqual(bytes);
    const end = first.byteLength - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 10, true)).toBe(1); // One directory entry.
  });

  it("rejects unsupported MIME and over-limit base bytes", () => {
    expect(() =>
      createSingleImageTrainingArchive({
        bytes: new Uint8Array([1]),
        mime: "image/gif",
      }),
    ).toThrow("PERSONA_TRAINING_BASE_INVALID");
    expect(() =>
      createSingleImageTrainingArchive({
        bytes: new Uint8Array(10 * 1024 * 1024 + 1),
        mime: "image/png",
      }),
    ).toThrow("PERSONA_TRAINING_BASE_INVALID");
  });
});
