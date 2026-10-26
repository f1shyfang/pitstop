import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  CANONICAL_MIGRATIONS,
  type FileHash,
  INHERITED_METADATA_SHA256,
  sha256,
  verifyManifest,
} from "./manifest";

export const INHERITED_IDS = [
  {
    id: "4a159e64-cee7-4dbf-a926-2fbc8c03d23a",
    prevId: "00000000-0000-0000-0000-000000000000",
  },
  {
    id: "15db18a7-9b73-4ca2-881f-0c69102f5e3f",
    prevId: "4a159e64-cee7-4dbf-a926-2fbc8c03d23a",
  },
  {
    id: "267fe7e1-2ab5-4726-bb8b-7b5ad5179324",
    prevId: "15db18a7-9b73-4ca2-881f-0c69102f5e3f",
  },
] as const;

const expectedTags = CANONICAL_MIGRATIONS.slice(0, 3).map(([name]) =>
  name.replace(/\.sql$/, ""),
);

type Journal = {
  version: string;
  dialect: string;
  entries: Array<{
    idx: number;
    version: string;
    when: number;
    tag: string;
    breakpoints: boolean;
  }>;
};

type Snapshot = {
  id: string;
  prevId: string;
  version: string;
  dialect: string;
  tables: object;
  enums: object;
};

export async function verifyInheritedHistory(
  drizzleRoot: string,
): Promise<FileHash[]> {
  const receipts = await verifyManifest(resolve(drizzleRoot, ".."));
  await verifySeededPrefix(drizzleRoot);
  return receipts;
}

export async function verifySeededPrefix(
  drizzleRoot: string,
): Promise<FileHash[]> {
  const receipts: FileHash[] = [];
  for (const [file, expected] of CANONICAL_MIGRATIONS.slice(0, 3)) {
    const digest = sha256(await readFile(join(drizzleRoot, file)));
    if (digest !== expected)
      throw new Error(`Seeded SQL prefix changed: ${file}`);
    receipts.push({ path: `drizzle/${file}`, sha256: digest });
  }
  for (const [file, expected] of Object.entries(INHERITED_METADATA_SHA256)) {
    const digest = sha256(await readFile(join(drizzleRoot, file)));
    if (digest !== expected)
      throw new Error(`Seeded inherited metadata changed: ${file}`);
    receipts.push({ path: `drizzle/${file}`, sha256: digest });
  }
  const metaRoot = join(drizzleRoot, "meta");
  const journal = JSON.parse(
    await readFile(join(metaRoot, "_journal.json"), "utf8"),
  ) as Journal;
  if (
    journal.version !== "7" ||
    journal.dialect !== "postgresql" ||
    journal.entries.length !== 3
  ) {
    throw new Error(
      "Inherited journal must remain exactly PostgreSQL version 7 entries 0000–0002",
    );
  }
  for (const [index, entry] of journal.entries.entries()) {
    if (
      entry.idx !== index ||
      entry.version !== "7" ||
      entry.tag !== expectedTags[index] ||
      !entry.breakpoints
    ) {
      throw new Error(`Unexpected inherited journal row at index ${index}`);
    }
    if (!Number.isSafeInteger(entry.when) || entry.when <= 0) {
      throw new Error(`Inherited journal timestamp ${index} is invalid`);
    }
    const snapshot = JSON.parse(
      await readFile(
        join(metaRoot, `${String(index).padStart(4, "0")}_snapshot.json`),
        "utf8",
      ),
    ) as Snapshot;
    const expected = INHERITED_IDS[index];
    if (
      snapshot.id !== expected.id ||
      snapshot.prevId !== expected.prevId ||
      snapshot.version !== "7" ||
      snapshot.dialect !== "postgresql"
    ) {
      throw new Error(`Inherited snapshot chain changed at index ${index}`);
    }
    if (Object.keys(snapshot.tables).length !== [1, 1, 10][index]) {
      throw new Error(
        `Inherited snapshot table count changed at index ${index}`,
      );
    }
  }
  const files = await readdir(metaRoot);
  if (
    files.some(
      (file) =>
        /^\d{4}_snapshot\.json$/.test(file) && Number(file.slice(0, 4)) > 2,
    )
  ) {
    throw new Error("Unexpected snapshot after inherited prefix 0002");
  }
  return receipts;
}

export async function initializeReconstruction(
  sourceDrizzle: string,
  targetDrizzle: string,
): Promise<void> {
  await verifyInheritedHistory(sourceDrizzle);
  try {
    await stat(targetDrizzle);
    throw new Error(
      `Recovery output already exists; refusing to reuse ${targetDrizzle}`,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await mkdir(join(targetDrizzle, "meta"), { recursive: true });
  for (const [file] of CANONICAL_MIGRATIONS.slice(0, 3)) {
    await copyFile(join(sourceDrizzle, file), join(targetDrizzle, file));
  }
  for (let index = 0; index < 3; index += 1) {
    const snapshot = `${String(index).padStart(4, "0")}_snapshot.json`;
    await copyFile(
      join(sourceDrizzle, "meta", snapshot),
      join(targetDrizzle, "meta", snapshot),
    );
  }
  await copyFile(
    join(sourceDrizzle, "meta", "_journal.json"),
    join(targetDrizzle, "meta", "_journal.json"),
  );
  const copiedHashes = await verifySeededPrefix(targetDrizzle);
  await writeFile(
    join(targetDrizzle, "..", "recovery-input-receipts.json"),
    `${JSON.stringify(copiedHashes, null, 2)}\n`,
    { flag: "wx" },
  );
}

export async function assertSingleJournalAppend(
  previousDir: string,
  currentDir: string,
  expectedIndex: number,
  expectedTag: string,
): Promise<void> {
  const previousBytes = await readFile(
    join(previousDir, "meta", "_journal.json"),
  );
  const current = JSON.parse(
    await readFile(join(currentDir, "meta", "_journal.json"), "utf8"),
  ) as Journal;
  const previous = JSON.parse(previousBytes.toString("utf8")) as Journal;
  if (
    expectedIndex !== previous.entries.length ||
    current.entries.length !== previous.entries.length + 1
  ) {
    throw new Error(
      `Expected exactly one journal append at index ${expectedIndex}`,
    );
  }
  const next = current.entries.at(-1);
  if (
    !next ||
    next.idx !== expectedIndex ||
    next.tag !== expectedTag ||
    next.version !== "7" ||
    !next.breakpoints
  ) {
    throw new Error(
      `Generated journal entry ${expectedIndex} is missing or malformed`,
    );
  }
  if (
    current.version !== previous.version ||
    current.dialect !== previous.dialect
  ) {
    throw new Error("Generated journal changed inherited version or dialect");
  }
  for (let index = 0; index < previous.entries.length; index += 1) {
    if (
      JSON.stringify(current.entries[index]) !==
      JSON.stringify(previous.entries[index])
    ) {
      throw new Error(`Generation rewrote inherited journal row ${index}`);
    }
    const file = `${String(index).padStart(4, "0")}_snapshot.json`;
    const [oldBytes, newBytes] = await Promise.all([
      readFile(join(previousDir, "meta", file)),
      readFile(join(currentDir, "meta", file)),
    ]);
    if (!oldBytes.equals(newBytes))
      throw new Error(`Generation rewrote inherited snapshot bytes ${file}`);
  }
  const previousLast = previous.entries.at(-1);
  if (!previousLast)
    throw new Error("Cannot append to an empty recovery journal");
  if (!Number.isSafeInteger(next.when) || next.when <= previousLast.when) {
    throw new Error(
      `Recovery journal timestamp ${expectedIndex} must strictly increase`,
    );
  }
  const snapshotPath = join(
    currentDir,
    "meta",
    `${String(expectedIndex).padStart(4, "0")}_snapshot.json`,
  );
  const snapshot = JSON.parse(await readFile(snapshotPath, "utf8")) as Snapshot;
  const priorSnapshot = JSON.parse(
    await readFile(
      join(
        currentDir,
        "meta",
        `${String(expectedIndex - 1).padStart(4, "0")}_snapshot.json`,
      ),
      "utf8",
    ),
  ) as Snapshot;
  if (
    snapshot.prevId !== priorSnapshot.id ||
    !snapshot.id ||
    snapshot.id === priorSnapshot.id
  ) {
    throw new Error(
      `Generated snapshot ${expectedIndex} has an invalid tool-produced UUID chain`,
    );
  }
}

export async function archiveAndRestoreCanonicalSql(
  candidateMigrationFile: string,
  canonicalSourceFile: string,
  canonicalOutputFile: string,
  proposedArchiveFile: string,
): Promise<void> {
  await mkdir(resolve(proposedArchiveFile, ".."), { recursive: true });
  await copyFile(candidateMigrationFile, proposedArchiveFile, 1);
  await readFile(proposedArchiveFile);
  await copyFile(canonicalSourceFile, canonicalOutputFile);
}
