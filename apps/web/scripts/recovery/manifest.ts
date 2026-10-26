import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export const RECOVERY_SOURCE = "5a648c7389c9614df5eb9ae0e1a4fbf6899c0a98";
export const EXPECTED_SQL_0012_SHA256 =
  "643fe98ad043ce2f27265403e0fc2e4dfbf09426b5f6fb7a668f5faa779a48de";

export const CANONICAL_MIGRATIONS = [
  [
    "0000_create_users.sql",
    "f4e8ca04ae553b7e2407435ae3a61edfc2ce9ad1e13714ca154f1aa888ac2b3f",
  ],
  [
    "0001_sudden_salo.sql",
    "7379641f4d6987fe01d42c5a8bb442c5f1e3aff7f6d6878a659798a67c2ff070",
  ],
  [
    "0002_identity_foundation.sql",
    "cb52a50fb912b3a27bdbafbb2c1a2e7ff3438acbf251e9297be91228006e7b7e",
  ],
  [
    "0003_brand.sql",
    "0e52dd190976ce63e101268000c44d3a55d92d1a5032f973935028eae57399ea",
  ],
  [
    "0004_intelligence.sql",
    "8eef9802585a35181994212b443d8600dab73682e273193461eb6e5aafddf87b",
  ],
  [
    "0005_planning.sql",
    "82dafd3a773dd14958eb24aae26a77ea2d84d2995b9533884d4b61e42fbb3330",
  ],
  [
    "0006_creative.sql",
    "562c2567c80495fbc30f1d9efdc524bcb0c11c191b8f2b45ce6e6516a4fbb749",
  ],
  [
    "0007_publishing.sql",
    "563edd02a52003ee51b11684d19d4467d041a9268564fe73775cd111744d06ef",
  ],
  [
    "0008_advertising.sql",
    "2322a57c46b5374630af7df3dab9190f1961581b0b65436180e479e69d9114f4",
  ],
  [
    "0009_performance.sql",
    "fd28627e0d25685eb0539aacbb710c74dc213c17c4e39ebf3ce3530bce0b68b3",
  ],
  [
    "0010_billing.sql",
    "a52acf0071196059101dbe33790f8f296f9aca9677fa8bd0148226b66bbe01ce",
  ],
  [
    "0011_provisioning.sql",
    "6a0656d3a7eb66df3e1650cc1e4d7875947b2d3beff4c78cdb9943f0027428fe",
  ],
  [
    "0012_billing_resource_allocation_workspace_id_unique.sql",
    EXPECTED_SQL_0012_SHA256,
  ],
] as const;

export const INHERITED_METADATA_SHA256 = {
  "meta/0000_snapshot.json":
    "1198d4ac892c648c4ce137060ce0c8908ec12b1fc9a6a1e1c497cc8d02c9b8eb",
  "meta/0001_snapshot.json":
    "b9aab7062f6272c139da1affb126e9f0d3f24594bc762ccfc6a656877c2de602",
  "meta/0002_snapshot.json":
    "ca6a8cd9f9d53f9ec3b3b1a7e419e9e2d3470bae8fcf78a8814827ce92216d8e",
  "meta/_journal.json":
    "a497cd30c33f01914c9e5e87e483cb6e6833a0c0888012f2c7a7cf22d8d90a1b",
} as const;

export type FileHash = { path: string; sha256: string };

export function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function verifyManifest(webRoot: string): Promise<FileHash[]> {
  const checks = [
    ...CANONICAL_MIGRATIONS.map(([file, expected]) => ({
      path: `drizzle/${file}`,
      expected,
    })),
    ...Object.entries(INHERITED_METADATA_SHA256).map(([file, expected]) => ({
      path: `drizzle/${file}`,
      expected,
    })),
  ];
  const actual: FileHash[] = [];
  for (const item of checks) {
    const digest = sha256(await readFile(resolve(webRoot, item.path)));
    if (digest !== item.expected) {
      throw new Error(
        `Frozen input changed: ${item.path} expected ${item.expected}, got ${digest}`,
      );
    }
    actual.push({ path: item.path, sha256: digest });
  }
  return actual;
}

export function validateOrderedPrefix(count: number): void {
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > CANONICAL_MIGRATIONS.length
  ) {
    throw new Error(
      `Prefix count must be an integer from 1 through 13; got ${count}`,
    );
  }
  for (let index = 0; index < CANONICAL_MIGRATIONS.length; index += 1) {
    const [name] = CANONICAL_MIGRATIONS[index];
    const expected = `${String(index).padStart(4, "0")}_`;
    if (!name.startsWith(expected))
      throw new Error(`Noncanonical order at ${name}`);
  }
}
