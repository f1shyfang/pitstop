import { randomUUID } from "node:crypto";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import {
  draftValidationReceipt,
  socialTextModel,
} from "@/lib/social-post-composition";
import { localChecks, modelFindings } from "../domain/validation";
import type { socialPostConfig } from "../infrastructure/config";
import { createSocialPostJobRunner } from "../infrastructure/runner";
import { createSocialPostHandler } from "../presentation/handler";

/** Test composition for PGlite/integration tests; production authorization and persistence remain real. */
export function createPersistedSocialPostFixture(input: {
  db: AppDb;
  actor: Actor;
  config?: ReturnType<typeof socialPostConfig>;
  modelFactory?: typeof socialTextModel;
  validateText?: Parameters<typeof createSocialPostHandler>[0]["validateText"];
}) {
  const modelFactory = input.modelFactory ?? socialTextModel;
  const validateText =
    input.validateText ??
    (async (context, text) => {
      const outcome = await modelFactory().validate(context, text, "allowed");
      if (outcome.status !== "response")
        throw new Error(
          "Deterministic checker fixture did not return a response.",
        );
      const findings = [
        ...modelFindings(context, text, outcome.value),
        ...localChecks(context, text),
      ];
      const mapFailed = findings.some(
        (f) => f.code === "STRUCTURE_MAPPING_FAILED",
      );
      return {
        passed: findings.length === 0,
        checkedAt: new Date().toISOString(),
        receipt: draftValidationReceipt(
          context,
          text,
          input.config ??
            ({
              modelVersion: "fixture-v1",
              checkerModel: "fixture-checker",
            } as ReturnType<typeof socialPostConfig>),
        ),
        factualSupport: {
          passed: !findings.some(
            (f) => f.code.includes("CLAIM") || f.code.includes("UNSUPPORTED"),
          ),
          unsupported: findings.filter(
            (f) => f.code.includes("CLAIM") || f.code.includes("UNSUPPORTED"),
          ),
        },
        rules: {
          passed: !findings.some((f) => f.code.includes("RULE")),
          violations: findings.filter((f) => f.code.includes("RULE")),
        },
        copyFidelity: {
          passed: !findings.some((f) => f.code.includes("COPY")),
          score: findings.some((f) => f.code.includes("COPY")) ? 0 : 1,
          notes: findings.filter((f) => f.code.includes("COPY")),
        },
        structureFidelity: {
          passed: outcome.value.structure.score >= 0.8 && !mapFailed,
          score: outcome.value.structure.score,
          notes: [
            ...outcome.value.structure.notes,
            ...(mapFailed
              ? ["Structure spans do not map to the confirmed roles."]
              : []),
          ],
          sections: outcome.value.structure.sections ?? [],
        },
      };
    });
  return {
    handle: createSocialPostHandler({
      db: input.db,
      actor: async () => input.actor,
      config: input.config,
      validateText,
      modelReady: () => true,
    }),
    worker: createSocialPostJobRunner({
      db: input.db,
      config: input.config,
      modelFactory,
    }),
    request(
      path: string[],
      method: "GET" | "POST" | "PATCH" = "GET",
      payload?: unknown,
      key = randomUUID(),
    ) {
      const url = `https://social-post-test.invalid/api/creative/social-posts/${path.join("/")}`;
      return new Request(url, {
        method,
        headers:
          method === "GET"
            ? {}
            : {
                Origin: "https://social-post-test.invalid",
                "Idempotency-Key": key,
                "Content-Type": "application/json",
              },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
    },
  };
}
