import "server-only";
import { z } from "zod";
import type { AppTx } from "@/lib/db";
import { defaultSelection } from "@/modules/brand/infrastructure/social-generation-evidence";
import { socialIdentity } from "@/modules/identity/application/social-access";
import { hash } from "../domain/context";
import {
  SocialPostError,
  type SocialRequestKey,
  type SocialScope,
  supersededRunSchema,
} from "../domain/contracts";
import type { Operation } from "../domain/operations";
import {
  loadRevision,
  projectRunVariant,
} from "../infrastructure/revision-repository";
import {
  enqueueSocialWork,
  operationIdentity,
  quoteSocialWork,
  replayGenerationQuote,
  socialRuntime,
} from "../infrastructure/runtime";
import {
  briefFieldsSchema,
  claimReplay,
  loadBrief,
  loadContext,
  loadOperationSource,
  type SocialWork,
  saveBrief,
} from "../infrastructure/source-repository";
import {
  buildPreparation,
  confirmPreview,
  preparePreview,
} from "./preparation";
import { currentValidation } from "./revisions";
import {
  authorizeRunStatus,
  authorizeSocialContext,
} from "./source-authorization";

const key = z.string().min(1).max(200);
const workspace = z.strictObject({ workspaceId: z.uuid() });
const mutation = workspace.extend({ operationId: z.uuid() });
const submit = mutation.extend({ quoteId: z.uuid(), consent: z.literal(true) });
export const commands = {
  defaults: workspace,
  brief: workspace,
  status: workspace,
  preparation: workspace,
  create: mutation.extend({ fields: briefFieldsSchema }),
  edit: mutation.extend({
    fields: briefFieldsSchema,
    expectedHeadVersion: z.int().positive(),
  }),
  preparationQuote: mutation.extend({
    briefRevision: key,
    mode: z.enum(["brand_only", "rag"]),
    exclusions: z.array(key).max(100),
    briefProcessing: z.literal("allowed"),
  }),
  prepare: submit,
  run: submit,
  preview: workspace,
  confirm: mutation.extend({
    signature: z.string().regex(/^[a-f0-9]{64}$/),
    confirmed: z.literal(true),
  }),
  generationQuote: mutation.extend({
    refine: z
      .strictObject({
        revisionId: key,
        expectedSelectionVersion: z.int().nonnegative(),
        instruction: z.string().trim().min(1).max(4000),
        processing: z.literal("allowed"),
      })
      .optional(),
  }),
  cancel: workspace.extend({ version: z.int().nonnegative() }),
};
export type Command = keyof typeof commands;
export function permissionFor(action: Command) {
  switch (action) {
    case "brief":
    case "status":
    case "preparation":
    case "defaults":
      return "read";
    case "create":
    case "edit":
      return "write";
    default:
      return "generate";
  }
}
function missing(): never {
  throw new SocialPostError("NOT_FOUND", 404);
}
function status(state: Operation) {
  return {
    operationId: state.id,
    phase: state.phase,
    version: state.version,
    purpose: state.purpose,
    checks: {},
  };
}

export async function executeSocialCommand(
  tx: AppTx,
  scope: SocialScope,
  action: Command,
  id: string,
  raw: unknown,
) {
  const { workspaceId, actor } = scope;
  const permission = permissionFor(action);
  const access = await socialIdentity.authorize(tx, scope, permission);
  // Paid work must be reviewable, including recovery previews. Confirmation
  // also writes a new immutable context. Creating a brief can be write-only.
  if (action === "edit" || (permission === "generate" && action !== "cancel"))
    await socialIdentity.authorize(tx, scope, "read");
  if (action === "confirm") await socialIdentity.authorize(tx, scope, "write");
  const identity = (operationId: string) =>
    operationIdentity(access, operationId);
  const data = commands[action].parse(raw);
  if (data.workspaceId !== workspaceId) missing();
  switch (action) {
    case "defaults":
      return { selection: await defaultSelection(tx, access) };
    case "brief":
      return loadBrief(tx, workspaceId, id);
    case "create":
    case "edit": {
      const input = commands[action].parse(data);
      const briefId = action === "create" ? input.operationId : id;
      const mutation = identity(input.operationId);
      if (
        !(await claimReplay(tx, mutation, hash({ action, briefId, input })))
      ) {
        // The current head may contain another member's later edits.
        if (action === "create")
          await socialIdentity.authorize(tx, scope, "read");
        return loadBrief(tx, workspaceId, briefId);
      }
      return saveBrief(tx, mutation, {
        briefId,
        revision: input.operationId,
        expectedHeadVersion:
          action === "edit" ? commands.edit.parse(data).expectedHeadVersion : 0,
        fields: input.fields,
      });
    }
    case "preparationQuote": {
      const input = commands.preparationQuote.parse(data);
      const brief = await loadBrief(tx, workspaceId, id);
      if (!brief.platform) throw new SocialPostError("INCOMPLETE_BRIEF", 422);
      const { policy } = socialRuntime(access, brief.platform);
      const context = await buildPreparation(
        tx,
        access,
        { ...input, briefId: id },
        policy,
      );
      return quoteSocialWork(tx, access, input.operationId, context, {
        purpose: "prepare",
      });
    }
    case "prepare":
    case "run": {
      const { quoteId, operationId } = submit.parse(data);
      const { binding } = await loadOperationSource(tx, identity(operationId));
      if (
        action === "prepare"
          ? binding.briefId !== id || binding.purpose !== "prepare"
          : !["full", "refine"].includes(binding.purpose)
      )
        missing();
      return status(await enqueueSocialWork(tx, access, operationId, quoteId));
    }
    case "preview": {
      const { binding } = await loadOperationSource(tx, identity(id));
      if (!["prepare", "recovery_prepare"].includes(binding.purpose)) missing();
      const { policy } = socialRuntime(access, binding.platform);
      const { context, signature } = await preparePreview(
        tx,
        access,
        { operationId: id, previewId: `preview-${id}` },
        policy,
      );
      // Local enforcement literals and unreviewed candidates never leave the server.
      return {
        previewId: context.id,
        signature,
        mode: context.mode,
        brief: context.brief,
        facts: context.facts.map(({ statement, qualifiers }) => ({
          statement,
          qualifiers,
        })),
        rules: context.rules.map(({ enforcement, externalText }) => ({
          enforcement,
          externalText,
        })),
        examples: context.examples.map(({ body, platform, ref }) => ({
          sourceId: ref.id,
          body,
          platform,
        })),
      };
    }
    case "confirm": {
      const input = commands.confirm.parse(data);
      const preview = await loadContext(tx, workspaceId, id);
      if (preview.actorId !== actor.userId || preview.stage !== "preview")
        missing();
      const rt = socialRuntime(access, preview.context.brief.platform);
      await rt.ensureMode(tx, preview.context.mode, preview.context.brief);
      await claimReplay(
        tx,
        identity(input.operationId),
        hash({ action, id, input }),
      );
      const context = await confirmPreview(
        tx,
        access,
        {
          previewId: id,
          signature: input.signature,
          contextId: input.operationId,
        },
        rt.policy,
      );
      return {
        contextId: context.id,
        admissionUntil: context.generationAdmissionUntil,
      };
    }
    case "generationQuote": {
      const { operationId, refine } = commands.generationQuote.parse(data);
      const stored = await loadContext(tx, workspaceId, id);
      if (
        stored.stage !== "confirmed" ||
        stored.actorId !== actor.userId ||
        stored.context.use !== "generation"
      )
        missing();
      // Published refinements no longer have a current parent. Recheck the
      // exact stored request and live authority before fresh admission.
      const replay = await replayGenerationQuote(
        tx,
        access,
        operationId,
        id,
        refine,
      );
      if (replay) return replay;
      const context = stored.context;
      const rt = socialRuntime(access, context.brief.platform);
      await authorizeSocialContext(
        tx,
        access,
        context,
        Date.now(),
        true,
        rt.policy,
      );
      let work: SocialWork = { purpose: "full", setId: operationId };
      if (refine) {
        const { revision, selection } = await loadRevision(
          tx,
          workspaceId,
          refine.revisionId,
          true,
        );
        if (
          revision.context.signature !== context.signature ||
          selection.version !== refine.expectedSelectionVersion
        )
          throw new SocialPostError("STALE_SELECTION");
        work = {
          purpose: "refine",
          expectedSelectionVersion: refine.expectedSelectionVersion,
          setId: revision.setId,
          variantId: revision.variantId,
          revisionId: revision.id,
          refinement: {
            parentText: revision.body,
            processing: "allowed",
            instruction: refine.instruction,
            slot: Number(revision.variantId.split(":").at(-1)),
          },
        };
      }
      return quoteSocialWork(tx, access, operationId, context, work);
    }
    case "status":
    case "preparation":
    case "cancel": {
      const operation = identity(id);
      const { binding } = await loadOperationSource(tx, operation);
      if (
        action === "preparation" &&
        !["prepare", "recovery_prepare"].includes(binding.purpose)
      )
        missing();
      const key: SocialRequestKey = { ...binding, actor };
      const rt = socialRuntime(access, binding.platform);
      if (action === "cancel")
        return status(
          await rt.runner.cancel(tx, key, commands.cancel.parse(data).version),
        );
      const state = await rt.runner.lookup(tx, key);
      if (!state || state.id !== id || state.purpose !== binding.purpose)
        missing();
      if (state.phase !== "completed") return status(state);
      if (state.purpose !== "full" && state.purpose !== "refine") {
        await rt.authorize(tx, operation);
        await rt.runner.result(tx, key);
        return { ...status(state), checks: state.checks };
      }

      // Authorize the original publication and hold the set guard while
      // projecting its slots. Never return the runner's historical bodies.
      const run = await authorizeRunStatus(tx, access, operation, rt.policy);
      const heads = [];
      for (const { slot, revisionId } of run.variants) {
        const head = await projectRunVariant(
          tx,
          workspaceId,
          run.setId,
          run.contextId,
          revisionId,
        );
        if (!head)
          return supersededRunSchema.parse({
            operationId: id,
            purpose: state.purpose,
            phase: state.phase,
            version: state.version,
            superseded: true,
          });
        heads.push({ ...head, slot });
      }
      const checks: Operation["checks"] = {};
      const variants = [];
      for (const { revision, selection, slot } of heads) {
        const validation = await currentValidation(
          tx,
          revision,
          revision.context.modelManifestVersion,
        );
        checks[revision.id] = validation?.state ?? "unavailable";
        variants.push({
          variantId: revision.variantId,
          revisionId: revision.id,
          body: revision.body,
          selection,
          slot,
        });
      }
      return { ...status(state), checks, setId: run.setId, variants };
    }
  }
}
