import type { PerformanceQuery } from "./database";

export function remainingConsentJobBudget(deadline: number): number {
  const remaining = Math.floor(deadline - Date.now());
  if (!Number.isSafeInteger(deadline) || remaining <= 0)
    throw new Error("performance_consent_job_deadline");
  return remaining;
}

export function consentJobQueryBudget(
  query: PerformanceQuery,
  deadline: number,
): PerformanceQuery {
  async function run<T>(statement: () => Promise<T>): Promise<T> {
    const remaining = remainingConsentJobBudget(deadline);
    await query`SELECT set_config('statement_timeout',${String(remaining)},true),set_config('lock_timeout',${String(remaining)},true)`;
    remainingConsentJobBudget(deadline);
    const result = await statement();
    remainingConsentJobBudget(deadline);
    return result;
  }
  const bounded = ((strings, ...values) =>
    run(() => query(strings, ...values))) as PerformanceQuery;
  bounded.unsafe = (text, values) => run(() => query.unsafe(text, values));
  bounded.json = query.json;
  bounded.array = query.array;
  return bounded;
}
