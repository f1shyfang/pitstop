import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";

export type ToolchainReceipt = {
  drizzleKit: string;
  drizzleOrm: string;
  driverResolution: "pg" | "postgres";
};

export function resolveInstalledKitDriver(
  webRoot: string,
): ToolchainReceipt["driverResolution"] {
  const kitRequire = createRequire(
    resolve(webRoot, "node_modules/drizzle-kit/bin.cjs"),
  );
  try {
    kitRequire.resolve("pg");
    return "pg";
  } catch {
    const appRequire = createRequire(resolve(webRoot, "package.json"));
    try {
      appRequire.resolve("postgres");
      return "postgres";
    } catch {
      throw new Error("Installed Drizzle Kit PostgreSQL driver is unavailable");
    }
  }
}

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
  return {
    drizzleKit: kitPackage.version,
    drizzleOrm: ormPackage.version,
    driverResolution: resolveInstalledKitDriver(webRoot),
  };
}
