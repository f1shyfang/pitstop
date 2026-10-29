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
      bytes,
      mime: "image/jpeg",
    });
    const view = new DataView(first.buffer, first.byteOffset, first.byteLength);
    expect(first).toEqual(second);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    const nameLength = view.getUint16(26, true);
    expect(new TextDecoder().decode(first.slice(30, 30 + nameLength))).toBe(
      "base.jpg",
    );
    expect(
      first.slice(30 + nameLength, 30 + nameLength + bytes.length),
    ).toEqual(bytes);
    expect(view.getUint32(first.byteLength - 22, true)).toBe(0x06054b50);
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
