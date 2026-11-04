export type FixtureOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; error: unknown };

export async function captureFixtureOutcome<T>(
  operation: () => Promise<T>,
): Promise<FixtureOutcome<T>> {
  try {
    return { ok: true, value: await operation() };
  } catch (error) {
    return { ok: false, error };
  }
}

export function finishFixtureOutcome<T>(
  body: FixtureOutcome<T>,
  cleanup: FixtureOutcome<void>,
): T {
  if (body.ok && cleanup.ok) return body.value;
  if (!body.ok && !cleanup.ok)
    throw new AggregateError(
      [body.error, cleanup.error],
      "Fixture body and cleanup both failed.",
      { cause: body.error },
    );
  if (!body.ok) throw body.error;
  if (!cleanup.ok) throw cleanup.error;
  throw new Error("Fixture outcome could not be resolved.");
}
