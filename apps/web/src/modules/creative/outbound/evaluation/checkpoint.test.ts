import {
  mkdtemp,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type CheckpointFileSystem, writeAtomicCheckpoint } from "./checkpoint";

const temporaryDirectories: string[] = [];

async function checkpointPath() {
  const directory = await mkdtemp(join(tmpdir(), "outbound-checkpoint-"));
  temporaryDirectories.push(directory);
  return { directory, path: join(directory, "checkpoint.json") };
}

function noSpaceError() {
  return Object.assign(new Error("disk full"), { code: "ENOSPC" });
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) =>
        import("node:fs/promises").then(({ rm }) =>
          rm(directory, { recursive: true, force: true }),
        ),
      ),
  );
});

describe("atomic evaluation checkpoints", () => {
  it("retries a partial ENOSPC write with identical bytes and atomically publishes once", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { directory, path } = await checkpointPath();
    await writeFile(path, "prior complete checkpoint");
    const payload = '{"result":"new complete checkpoint"}\n';
    const attempts: Array<string | Uint8Array> = [];
    const waits = vi.fn(async (_milliseconds: number) => {});
    const receipts: unknown[] = [];
    let writes = 0;
    const io: CheckpointFileSystem = {
      async writeFile(tempPath, data, options) {
        attempts.push(data);
        writes += 1;
        if (writes === 1) {
          await writeFile(tempPath, "partial bytes", options);
          throw noSpaceError();
        }
        await writeFile(tempPath, data, options);
      },
      rename,
      unlink,
    };

    await writeAtomicCheckpoint(path, payload, {
      fileSystem: io,
      wait: waits,
      onRetry: (receipt) => receipts.push(receipt),
    });

    expect(attempts).toEqual([payload, payload]);
    expect(waits).toHaveBeenCalledTimes(1);
    expect(waits).toHaveBeenCalledWith(5000);
    expect(receipts).toEqual([{ code: "ENOSPC", attempt: 1, delayMs: 5000 }]);
    expect(await readFile(path, "utf8")).toBe(payload);
    expect(await readdir(directory)).toEqual(["checkpoint.json"]);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it("keeps the prior checkpoint and removes its partial temp after bounded ENOSPC", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { directory, path } = await checkpointPath();
    await writeFile(path, "prior complete checkpoint");
    const waits = vi.fn(async (_milliseconds: number) => {});
    const receipts: unknown[] = [];
    const io: CheckpointFileSystem = {
      async writeFile(tempPath, _data, options) {
        await writeFile(tempPath, "partial bytes", options);
        throw noSpaceError();
      },
      rename,
      unlink,
    };

    await expect(
      writeAtomicCheckpoint(path, "unpublished", {
        fileSystem: io,
        wait: waits,
        maxAttempts: 3,
        onRetry: (receipt) => receipts.push(receipt),
      }),
    ).rejects.toMatchObject({ code: "ENOSPC" });

    expect(waits).toHaveBeenCalledTimes(2);
    expect(receipts).toEqual([
      { code: "ENOSPC", attempt: 1, delayMs: 5000 },
      { code: "ENOSPC", attempt: 2, delayMs: 5000 },
    ]);
    expect(await readFile(path, "utf8")).toBe("prior complete checkpoint");
    expect(await readdir(directory)).toEqual(["checkpoint.json"]);
  });

  it("does not retry other filesystem errors and preserves the prior checkpoint", async () => {
    const { directory, path } = await checkpointPath();
    await writeFile(path, "prior complete checkpoint");
    const waits = vi.fn(async (_milliseconds: number) => {});
    const denied = Object.assign(new Error("permission denied"), {
      code: "EACCES",
    });
    let writes = 0;
    const io: CheckpointFileSystem = {
      async writeFile(tempPath, _data, options) {
        writes += 1;
        await writeFile(tempPath, "partial bytes", options);
        throw denied;
      },
      rename,
      unlink,
    };

    await expect(
      writeAtomicCheckpoint(path, "unpublished", {
        fileSystem: io,
        wait: waits,
      }),
    ).rejects.toBe(denied);

    expect(writes).toBe(1);
    expect(waits).not.toHaveBeenCalled();
    expect(await readFile(path, "utf8")).toBe("prior complete checkpoint");
    expect(await readdir(directory)).toEqual(["checkpoint.json"]);
  });

  it("copies byte payloads once so a retry callback cannot change the published bytes", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { path } = await checkpointPath();
    const payload = new Uint8Array([65, 66, 67]);
    let writes = 0;
    const io: CheckpointFileSystem = {
      async writeFile(tempPath, data, options) {
        writes += 1;
        if (writes === 1) {
          await writeFile(tempPath, "partial", options);
          throw noSpaceError();
        }
        await writeFile(tempPath, data, options);
      },
      rename,
      unlink,
    };

    await writeAtomicCheckpoint(path, payload, {
      fileSystem: io,
      wait: async () => {},
      onRetry: () => {
        payload[0] = 90;
      },
    });

    expect([...new Uint8Array(await readFile(path))]).toEqual([65, 66, 67]);
  });

  it("does not remove a colliding temp file after exclusive creation reports EEXIST", async () => {
    const { directory, path } = await checkpointPath();
    await writeFile(path, "prior complete checkpoint");
    const waits = vi.fn(async (_milliseconds: number) => {});
    let collisionPath = "";
    const exists = Object.assign(new Error("file already exists"), {
      code: "EEXIST",
    });
    const io: CheckpointFileSystem = {
      async writeFile(tempPath) {
        collisionPath = tempPath;
        await writeFile(tempPath, "another writer's file");
        throw exists;
      },
      rename,
      unlink,
    };

    await expect(
      writeAtomicCheckpoint(path, "unpublished", {
        fileSystem: io,
        wait: waits,
      }),
    ).rejects.toBe(exists);

    expect(waits).not.toHaveBeenCalled();
    expect(await readFile(path, "utf8")).toBe("prior complete checkpoint");
    const collisionName = collisionPath.slice(
      collisionPath.lastIndexOf("/") + 1,
    );
    expect(await readFile(collisionPath, "utf8")).toBe("another writer's file");
    expect((await readdir(directory)).sort()).toEqual(
      ["checkpoint.json", collisionName].sort(),
    );
  });

  it("cleans its temp and retains the prior checkpoint when atomic rename fails", async () => {
    const { directory, path } = await checkpointPath();
    await writeFile(path, "prior complete checkpoint");
    const renameFailure = Object.assign(new Error("rename failed"), {
      code: "EIO",
    });
    const waits = vi.fn(async (_milliseconds: number) => {});
    const io: CheckpointFileSystem = {
      writeFile,
      async rename() {
        throw renameFailure;
      },
      unlink,
    };

    await expect(
      writeAtomicCheckpoint(path, "unpublished", {
        fileSystem: io,
        wait: waits,
      }),
    ).rejects.toBe(renameFailure);

    expect(waits).not.toHaveBeenCalled();
    expect(await readFile(path, "utf8")).toBe("prior complete checkpoint");
    expect(await readdir(directory)).toEqual(["checkpoint.json"]);
  });

  it("retries ENOSPC from rename without replacing the prior checkpoint early", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { path } = await checkpointPath();
    await writeFile(path, "prior complete checkpoint");
    const payload = "complete replacement";
    const waits = vi.fn(async (_milliseconds: number) => {});
    const temps: string[] = [];
    let renames = 0;
    const io: CheckpointFileSystem = {
      async writeFile(tempPath, data, options) {
        temps.push(tempPath);
        await writeFile(tempPath, data, options);
      },
      async rename(source, destination) {
        renames += 1;
        if (renames === 1) {
          expect(await readFile(path, "utf8")).toBe(
            "prior complete checkpoint",
          );
          throw noSpaceError();
        }
        await rename(source, destination);
      },
      unlink,
    };

    await writeAtomicCheckpoint(path, payload, { fileSystem: io, wait: waits });

    expect(temps).toHaveLength(2);
    expect(waits).toHaveBeenCalledTimes(1);
    expect(waits).toHaveBeenCalledWith(5000);
    expect(await readFile(path, "utf8")).toBe(payload);
  });

  it("creates a private unique sibling temp before renaming it to the checkpoint", async () => {
    const { directory, path } = await checkpointPath();
    const event: Array<[string, string, string?]> = [];
    const io: CheckpointFileSystem = {
      async writeFile(tempPath, data, options) {
        event.push(["write", tempPath, String(options.mode)]);
        await writeFile(tempPath, data, options);
      },
      async rename(source, destination) {
        event.push(["rename", source, destination]);
        await rename(source, destination);
      },
      unlink,
    };

    await writeAtomicCheckpoint(path, "complete", { fileSystem: io });

    expect(event).toHaveLength(2);
    const [writeEvent, renameEvent] = event;
    expect(writeEvent?.[0]).toBe("write");
    expect(writeEvent?.[1]).toMatch(
      new RegExp(`^${directory}/checkpoint\\.json\\.[0-9a-f-]{36}\\.tmp$`),
    );
    expect(writeEvent?.[2]).toBe(String(0o600));
    expect(renameEvent?.[0]).toBe("rename");
    expect(renameEvent?.[1]).toBe(writeEvent?.[1]);
    expect(renameEvent?.[2]).toBe(path);
    expect(await readFile(path, "utf8")).toBe("complete");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });
});
