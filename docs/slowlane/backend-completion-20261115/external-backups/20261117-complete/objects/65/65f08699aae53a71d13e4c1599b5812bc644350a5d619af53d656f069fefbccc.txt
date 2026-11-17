/** TEST ONLY: owned local artifacts and genuine registered native fixture. */
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openResearchFixture } from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";

const artifacts = new Set<string>();
export function nativeWebRoot() {
  const configured = process.env.INSTAGRAM_NATIVE_WEB_ROOT;
  if (configured && !isAbsolute(configured))
    throw new Error("native_web_root_must_be_absolute");
  return configured ?? fileURLToPath(new URL("../../../", import.meta.url));
}
export function nativeRepositoryRoot() {
  return resolve(nativeWebRoot(), "../..");
}
export async function createNativeArtifactRoot() {
  const directory = await mkdtemp(join(tmpdir(), "slowlane-instagram-native-"));
  artifacts.add(directory);
  return directory;
}
export function nativeEvidenceDirectory(work: string) {
  const configured = process.env.INSTAGRAM_NATIVE_EVIDENCE_DIR;
  if (!configured || !isAbsolute(configured))
    throw new Error("explicit_native_evidence_directory_required");
  const directory = join(configured, basename(work));
  mkdirSync(directory, { recursive: true });
  return directory;
}
export function nativeEvidencePath(name: string) {
  if (!/^[a-z0-9-]+[.]json$/u.test(name))
    throw new Error("closed_native_witness_name_required");
  const directory = process.env.V3_NEGATIVE_EVIDENCE_DIR;
  if (!directory || !isAbsolute(directory))
    throw new Error("native_witness_directory_missing");
  return join(directory, name);
}
export async function cleanupNativeArtifacts() {
  for (const directory of [...artifacts]) {
    // These paths are minted here with mkdtemp; no caller path enters deletion.
    await rm(directory, { recursive: true, force: true });
    artifacts.delete(directory);
  }
}
export async function openRegisteredInstagramFixture(url: string) {
  const webRoot = nativeWebRoot();
  const journal: unknown = JSON.parse(
    await readFile(join(webRoot, "drizzle/meta/_journal.json"), "utf8"),
  );
  if (
    !journal ||
    typeof journal !== "object" ||
    !("entries" in journal) ||
    !Array.isArray(journal.entries) ||
    journal.entries.length !== 26 ||
    journal.entries[25]?.tag !== "0033_instagram_publication_v3"
  )
    throw new Error("actual_registered_twenty_six_entry_chain_required");
  const sql = await readFile(
    join(webRoot, "drizzle/0033_instagram_publication_v3.sql"),
  );
  if (
    createHash("sha256").update(sql).digest("hex") !==
    "2fb0af64941382192e610f4e6d4ef81d609a2adb7a2efcc4f44e05d38af0db5c"
  )
    throw new Error("reviewed_canonical_instagram_body_changed");
  // Allocation/role/OID/server/directory guards and fresh owned namespace remain
  // inside the actual shared fixture. No candidate DDL or prefix replay here.
  return openResearchFixture(url, 26);
}
