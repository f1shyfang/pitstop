import { writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  type PersistedAttemptEvidence,
  successfulProviderInvocationId,
} from "./attempt-evidence";
import { runQualityEvaluation } from "./run-quality";

describe("quality evaluation safety gates", () => {
  it("rejects multi-case spending without an explicit full-quality flag", async () => {
    await expect(runQualityEvaluation(["--limit", "2"])).rejects.toThrow(
      /explicit --full-quality/,
    );
  });

  it("rejects full runs unless the frozen manifest is pinned", async () => {
    await expect(
      runQualityEvaluation([
        "--limit",
        "180",
        "--full-quality",
        "--phase",
        "all",
        "--source-commit",
        "not-verified",
        "--manifest-sha256",
        "wrong",
      ]),
    ).rejects.toThrow(/frozen manifest SHA-256/);
  });
});

const requestedLimit = Number(process.env.OUTBOUND_QUALITY_LIMIT ?? 0);
const enabled =
  requestedLimit === 1 ||
  (requestedLimit === 180 && process.env.OUTBOUND_QUALITY_FULL === "1");
const suite = describe.skipIf(!enabled);

suite("bounded real outbound quality evaluation", () => {
  it("runs one frozen synthetic fixture through native admission, provider and Billing", async () => {
    if (!enabled)
      throw new Error(
        "Use limit=1 smoke or explicitly enable the full 180-generation/120-validation gate.",
      );
    const argv = ["--limit", String(requestedLimit)];
    if (requestedLimit === 180)
      argv.push(
        "--full-quality",
        "--phase",
        "all",
        "--source-commit",
        process.env.OUTBOUND_QUALITY_SOURCE_COMMIT ?? "",
        "--manifest-sha256",
        process.env.OUTBOUND_QUALITY_MANIFEST_SHA256 ?? "",
      );
    const result = await runQualityEvaluation(argv);
    if (requestedLimit === 180) {
      const generations = result.generationResults as Array<{
        persisted: {
          jobState: string;
          attemptCount: number;
          attempts: PersistedAttemptEvidence[];
          candidates: unknown[];
        };
      }>;
      const validations = result.validationResults as Array<{
        expectedVerdict: string;
        persisted: {
          jobState: string;
          actualVerdict: string;
          attemptCount: number;
          attempts: PersistedAttemptEvidence[];
        };
      }>;
      expect(generations).toHaveLength(180);
      expect(validations).toHaveLength(120);
      expect(
        generations.every(
          (item) =>
            item.persisted.jobState === "succeeded" &&
            item.persisted.candidates.length === 3 &&
            Boolean(successfulProviderInvocationId(item.persisted)),
        ),
      ).toBe(true);
      expect(
        validations.every(
          (item) =>
            item.persisted.jobState ===
              (item.expectedVerdict === "block" ? "blocked" : "succeeded") &&
            item.persisted.actualVerdict === item.expectedVerdict &&
            Boolean(
              successfulProviderInvocationId({
                ...item.persisted,
                acceptedJobStates:
                  item.expectedVerdict === "block"
                    ? ["blocked"]
                    : ["succeeded"],
              }),
            ),
        ),
      ).toBe(true);
      return;
    }
    const results = result.generationResults as Array<{
      persisted: {
        jobState: string;
        attemptCount: number;
        obligation: { state: string };
        attempts: PersistedAttemptEvidence[];
        candidates: unknown[];
      };
    }>;
    expect(results).toHaveLength(1);
    expect(results[0]?.persisted.jobState).toBe("succeeded");
    expect(results[0]?.persisted.obligation.state).toBe("debited");
    expect(results[0]?.persisted.candidates).toHaveLength(3);
    if (!results[0]) throw new Error("Smoke generation result missing.");
    expect(successfulProviderInvocationId(results[0].persisted)).toEqual(
      expect.any(String),
    );
    const outputPath = process.env.OUTBOUND_QUALITY_OUTPUT;
    if (outputPath)
      await writeFile(outputPath, `${JSON.stringify(result, null, 2)}\n`, {
        mode: 0o600,
      });
    else console.log(JSON.stringify(result));
  }, 180_000);
});
