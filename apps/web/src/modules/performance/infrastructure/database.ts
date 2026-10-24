import postgres from "postgres";
import { PerformanceError } from "../domain/contracts";

let client: ReturnType<typeof postgres> | undefined;

function getClient() {
  if (client) return client;
  const url = process.env.PERFORMANCE_DATABASE_URL;
  if (!url)
    throw new PerformanceError(
      "UPSTREAM_FAILED",
      "Performance database integration is not configured",
      503,
    );
  if (process.env.DATABASE_URL && url === process.env.DATABASE_URL) {
    throw new PerformanceError(
      "UPSTREAM_FAILED",
      "Performance database must use an isolated connection",
      503,
    );
  }
  client = postgres(url, { max: 5, idle_timeout: 20, connect_timeout: 10 });
  return client;
}

/** Lazy and explicitly isolated; never falls back to the repository DATABASE_URL. */
const callable = (() => getClient()) as unknown as ReturnType<typeof postgres>;
export const performanceSql = new Proxy(callable, {
  apply(_target, thisArg, args) {
    return Reflect.apply(getClient(), thisArg, args);
  },
  get(_target, property) {
    const actual = getClient();
    const value = Reflect.get(actual, property, actual);
    return typeof value === "function" ? value.bind(actual) : value;
  },
});
