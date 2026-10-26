export const KIT_NO_CHANGE_MARKER = "No schema changes, nothing to migrate";

export function assertKitNoChangeEvidence(
  stdout: string,
  stderr: string,
): void {
  const errors = [stdout, stderr].flatMap((text) =>
    text
      .split(/\r?\n/)
      .filter((line) =>
        /\b(error|failed|failure|cannot|could not|no schema files found)\b/i.test(
          line,
        ),
      ),
  );
  if (errors.length)
    throw new Error(
      `Drizzle Kit emitted error evidence: ${errors.join(" | ")}`,
    );
  if (!stdout.includes(KIT_NO_CHANGE_MARKER))
    throw new Error(
      "Drizzle Kit did not emit its explicit no-change success marker",
    );
}
