import { PGlite } from "@electric-sql/pglite";
import { afterAll, afterEach, beforeEach } from "vitest";

/** Reuses engines for serial public-schema fixtures, not cluster/connection-isolation tests. */
export class PgliteTestPool {
  private readonly clients = new Set<PGlite>();
  private readonly available: PGlite[] = [];
  private closed = false;

  async acquire(): Promise<PGlite> {
    if (this.closed) throw new Error("Test database pool is closed.");
    const client = this.available.pop();
    if (client) {
      if (client.closed) {
        this.clients.delete(client);
        return this.acquire();
      }
      if (client.isInTransaction()) await client.exec("ROLLBACK");
      await client.exec(`
        RESET ROLE;
        RESET ALL;
        DISCARD TEMP;
        DROP SCHEMA IF EXISTS public CASCADE;
        CREATE SCHEMA public AUTHORIZATION pg_database_owner;
        GRANT USAGE ON SCHEMA public TO PUBLIC;
      `);
      return client;
    }
    const fresh = new PGlite();
    this.clients.add(fresh);
    return fresh;
  }

  release(client: PGlite): void {
    if (!this.clients.has(client))
      throw new Error("Database does not belong to this test pool.");
    if (!this.available.includes(client)) this.available.push(client);
  }

  releaseAll(): void {
    for (const client of this.clients) this.release(client);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await Promise.all(
      [...this.clients]
        .filter((client) => !client.closed)
        .map((client) => client.close()),
    );
    this.clients.clear();
    this.available.length = 0;
  }
}

export function setupPgliteTestPool(): PgliteTestPool {
  const pool = new PgliteTestPool();
  beforeEach(({ task }) => {
    if (task.concurrent)
      throw new Error("PGlite fixture pools require serial test cases.");
  });
  afterEach(() => pool.releaseAll());
  afterAll(() => pool.close());
  return pool;
}
