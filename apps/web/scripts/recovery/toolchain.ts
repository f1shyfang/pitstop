import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";

export type ToolchainReceipt = {
  drizzleKit: string;
  drizzleOrm: string;
  driverResolution: "pg" | "postgres";
};

export async function assertToolchain(
  webRoot: string,
): Promise<ToolchainReceipt> {
  const kitPackage = JSON.parse(
    await readFile(
      resolve(webRoot, "node_modules/drizzle-kit/package.json"),
      "utf8",
    ),
  ) as { version: string };
  const ormPackage = JSON.parse(
    await readFile(
      resolve(webRoot, "node_modules/drizzle-orm/package.json"),
      "utf8",
    ),
  ) as { version: string };
  if (kitPackage.version !== "0.31.11" || ormPackage.version !== "0.44.7") {
    throw new Error(
      `Recovery requires drizzle-kit 0.31.11 + drizzle-orm 0.44.7; found ${kitPackage.version} + ${ormPackage.version}`,
    );
  }
  const kitRequire = createRequire(
    resolve(webRoot, "node_modules/drizzle-kit/bin.cjs"),
  );
  let driverResolution: ToolchainReceipt["driverResolution"];
  try {
    kitRequire.resolve("pg");
    driverResolution = "pg";
  } catch {
    const appRequire = createRequire(resolve(webRoot, "package.json"));
    try {
      appRequire.resolve("pg");
      driverResolution = "pg";
    } catch {
      appRequire.resolve("postgres");
      driverResolution = "postgres";
    }
  }
  return {
    drizzleKit: kitPackage.version,
    drizzleOrm: ormPackage.version,
    driverResolution,
  };
}
