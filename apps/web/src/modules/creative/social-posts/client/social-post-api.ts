"use client";

import { z } from "zod";
import type { CreativeWorkspaceApi } from "../../client/workspace-client";

import { supersededRunSchema } from "../domain/contracts";

const id = z.string().min(1).max(200);
const mode = z.enum(["brand_only", "rag"]);
const scopeSchema = z.object({
  platform: z.enum(["x", "linkedin"]),
  subject: z.object({
    brandId: id,
    productId: id.nullable(),
    speakerId: id.nullable(),
  }),
});
const briefSchema = scopeSchema.extend({
  id,
  revision: id,
  workspaceId: id,
  topic: z.string(),
  takeaway: z.string(),
  audience: z.string(),
  objective: z.string(),
});
const quoteSchema = z.object({
  operationId: id,
  quoteId: id,
  units: z.string().regex(/^[1-9]\d*$/),
  expiresAt: z.iso.datetime({ offset: true }),
});
const previewSchema = z.object({
  previewId: id,
  signature: id,
  mode,
  brief: briefSchema,
  facts: z
    .array(z.object({ statement: z.string(), qualifiers: z.array(z.string()) }))
    .min(2),
  rules: z.array(
    z.object({ enforcement: id, externalText: z.string().nullable() }),
  ),
  examples: z
    .array(z.object({ sourceId: id, body: z.string(), platform: id }))
    .max(5),
});
const selectionSchema = z.object({
  setId: id,
  variantId: id.nullable(),
  revisionId: id.nullable(),
  version: z.int().nonnegative(),
});
const revisionSchema = z.object({
  setId: id,
  variantId: id,
  revisionId: id,
  selection: selectionSchema,
});
const variantSchema = revisionSchema
  .omit({ setId: true })
  .extend({ body: z.string(), slot: z.int().min(1).max(3) });
const statusSchema = z.strictObject({
  operationId: id,
  phase: z.enum([
    "queued",
    "generating",
    "validating",
    "failed",
    "cancelled",
    "expired",
    "reconciliation_pending",
    "completed",
  ]),
  purpose: z.enum([
    "prepare",
    "recovery_prepare",
    "full",
    "refine",
    "validate",
  ]),
  version: z.int().positive(),
  checks: z.record(id, z.string()),
  setId: id.optional(),
  variants: z.array(variantSchema).optional(),
});
export type Mode = z.infer<typeof mode>;
export type Selection = z.infer<typeof selectionSchema>;
export type Preview = z.infer<typeof previewSchema>;
export type BriefFields = Pick<
  Preview["brief"],
  "topic" | "audience" | "objective" | "takeaway"
>;
export type Sources = z.infer<typeof scopeSchema> & { modes: Mode[] };
export type Run =
  | (z.infer<typeof statusSchema> & { superseded?: false })
  | (z.infer<typeof supersededRunSchema> & {
      checks?: never;
      setId?: never;
      variants?: never;
    });

// Browser recovery stores locators only. Never retain a quote, approval,
// instruction, source excerpt or draft. Every reopen reauthorizes via GET.
const markerSchema = z.strictObject({
  operationId: z.uuid(),
  purpose: statusSchema.shape.purpose,
  mode,
  fullId: z.uuid().optional(),
  target: selectionSchema.optional(),
  targetSlot: z.int().min(1).max(3).optional(),
});
export type RunMarker = z.infer<typeof markerSchema>;
export function runStorage(actorId: string, workspaceId: string) {
  const key = JSON.stringify(["social.run.v1", actorId, workspaceId]);
  return {
    read() {
      const raw = sessionStorage.getItem(key);
      return raw ? markerSchema.parse(JSON.parse(raw)) : undefined;
    },
    save(marker: RunMarker) {
      sessionStorage.setItem(key, JSON.stringify(markerSchema.parse(marker)));
    },
    clear() {
      sessionStorage.removeItem(key);
    },
  };
}
export function sameSelection(a: Selection, b: Selection) {
  return (
    a.setId === b.setId &&
    a.version === b.version &&
    a.variantId === b.variantId &&
    a.revisionId === b.revisionId
  );
}
function matchesHead(selection: Selection, rows: Variant[], full: boolean) {
  if (selection.variantId === null || selection.revisionId === null)
    return selection.variantId === null && selection.revisionId === null;
  const selected = rows.find(
    (v) =>
      v.variantId === selection.variantId ||
      v.revisionId === selection.revisionId,
  );
  return selected
    ? selected.variantId === selection.variantId &&
        selected.revisionId === selection.revisionId
    : !full;
}

export type Variant = z.infer<typeof variantSchema>;
export type Ticket = z.infer<typeof quoteSchema> & {
  purpose: Run["purpose"];
  resource: string;
  expectedSelectionVersion?: number;
};
type ApiScope = Pick<CreativeWorkspaceApi, "signal" | "isCurrent">;
export class SocialApiError extends Error {
  constructor(
    readonly code: string,
    readonly status = 409,
  ) {
    super(code);
  }
}
export function failureText(error: unknown) {
  if (error instanceof SocialApiError) {
    if (
      [401, 403, 404].includes(error.status) ||
      ["SOURCE_QUARANTINED", "FORBIDDEN"].includes(error.code)
    )
      return "Access changed. Check your workspace permissions and try again.";
    if (["INSUFFICIENT_EXAMPLES", "SPARSE_RETRIEVAL"].includes(error.code))
      return "Too few eligible examples. Review your sources or choose another available mode.";
    if (
      [
        "STALE_SELECTION",
        "SELECTION_CONFLICT",
        "REVISION_CONFLICT",
        "CONTEXT_STALE",
      ].includes(error.code)
    )
      return "This draft changed. Refresh its status before continuing.";
    if (error.code === "INSUFFICIENT_CREDITS")
      return "There are not enough credits for this request.";
    if (error.code === "QUOTE_EXPIRED")
      return "This quote expired. Request a new price.";
    if (error.code === "LOCAL_VALIDATION_BLOCKED")
      return "Check the length, links and wording before validation.";
    if (error.code === "FOUNDATION_UNAVAILABLE")
      return "Social posts are unavailable for this workspace right now.";
    if (error.code === "CLIPBOARD_FAILED")
      return "Copy failed. Allow clipboard access and try again.";
  }
  return "We could not complete this request. Check your connection and try again.";
}
function segment(value: string) {
  if (!value || value === "." || value === "..")
    throw new SocialApiError("NOT_FOUND", 404);
  return encodeURIComponent(value);
}

// Social commands return direct JSON, unlike the generic workspace envelope.
// Keep the same actor-generation fence and abort signal around every request.
export function socialPostApi(workspaceId: string, scope: ApiScope) {
  function current() {
    if (scope.signal?.aborted || scope.isCurrent?.() === false)
      throw new DOMException("Workspace changed", "AbortError");
  }
  async function request<T>(
    path: string,
    schema: z.ZodType<T>,
    body?: object,
    method = "POST",
  ) {
    current();
    const query = body ? "" : `?${new URLSearchParams({ workspaceId })}`;
    const url = `/api/creative/social-posts/${path}${query}`;
    const response = await fetch(url, {
      method: body ? method : "GET",
      credentials: "same-origin",
      cache: "no-store",
      signal: scope.signal,
      ...(body
        ? {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...body, workspaceId }),
          }
        : {}),
    });
    const data: unknown = await response.json();
    current();
    if (!response.ok) {
      const failure = z
        .object({
          code: id.optional(),
          error: z.object({ code: id }).optional(),
        })
        .safeParse(data).data;
      throw new SocialApiError(
        failure?.error?.code ?? failure?.code ?? "UNAVAILABLE",
        response.status,
      );
    }
    return schema.parse(data);
  }
  const mutation = () => ({ operationId: crypto.randomUUID() });
  async function ticket(
    path: string,
    resource: string,
    purpose: Run["purpose"],
    fields: object,
    expectedSelectionVersion?: number,
  ): Promise<Ticket> {
    const { operationId } = mutation();
    const quote = await request(path, quoteSchema, { operationId, ...fields });
    if (quote.operationId !== operationId)
      throw new SocialApiError("QUOTE_MISMATCH");
    if (Date.parse(quote.expiresAt) <= Date.now())
      throw new SocialApiError("QUOTE_EXPIRED");
    return { ...quote, resource, purpose, expectedSelectionVersion };
  }
  return {
    async sources(): Promise<Sources> {
      const { modes } = await request(
        "capabilities",
        z.object({ available: z.literal(true), modes: z.array(mode).min(1) }),
      );
      const { selection } = await request(
        "briefs",
        z.object({ selection: scopeSchema }),
      );
      return { ...selection, modes: [...new Set(modes)] };
    },
    async prepare(
      sources: Sources,
      choice: Mode,
      fields: BriefFields,
      exclusions: string[] = [],
    ) {
      if (!sources.modes.includes(choice))
        throw new SocialApiError("FORBIDDEN", 403);
      const { platform, subject } = sources;
      const brief = await request("briefs", briefSchema, {
        ...mutation(),
        fields: { ...fields, platform, subject },
      });
      if (
        brief.workspaceId !== workspaceId ||
        brief.platform !== platform ||
        brief.subject.brandId !== subject.brandId ||
        brief.subject.productId !== subject.productId ||
        brief.subject.speakerId !== subject.speakerId
      )
        throw new SocialApiError("CONTEXT_STALE");
      return ticket(
        `briefs/${segment(brief.id)}/preparation-quote`,
        brief.id,
        "prepare",
        {
          briefRevision: brief.revision,
          mode: choice,
          exclusions: choice === "rag" ? exclusions : [],
          briefProcessing: "allowed",
        },
      );
    },
    async preview(
      operationId: string,
      choice: Mode,
      exclusions: string[] = [],
    ) {
      const result = await request(
        `preparations/${segment(operationId)}`,
        previewSchema,
        {},
      );
      if (
        result.mode !== choice ||
        result.brief.workspaceId !== workspaceId ||
        result.examples.some(
          (e) =>
            e.platform !== result.brief.platform ||
            exclusions.includes(e.sourceId),
        )
      )
        throw new SocialApiError("CONTEXT_STALE");
      if (
        choice === "rag"
          ? result.examples.length < 2 ||
            new Set(result.examples.map((e) => e.sourceId)).size !==
              result.examples.length
          : result.examples.length !== 0
      )
        throw new SocialApiError("INSUFFICIENT_EXAMPLES");
      return result;
    },
    confirm(preview: Preview, operationId = mutation().operationId) {
      return request(
        `contexts/${segment(preview.previewId)}/confirm`,
        z.object({ contextId: id, admissionUntil: z.string().nullable() }),
        { operationId, signature: preview.signature, confirmed: true },
      );
    },
    generate(
      contextId: string,
      refine?: {
        revisionId: string;
        expectedSelectionVersion: number;
        instruction: string;
      },
    ) {
      return ticket(
        `contexts/${segment(contextId)}/generation-quote`,
        contextId,
        refine ? "refine" : "full",
        refine ? { refine: { ...refine, processing: "allowed" } } : {},
      );
    },
    check(
      revisionId: string,
      expectedSelectionVersion: number,
      recovery = false,
    ) {
      return ticket(
        `revisions/${segment(revisionId)}/${recovery ? "recovery-preparation" : "validation"}-quote`,
        revisionId,
        recovery ? "recovery_prepare" : "validate",
        { expectedSelectionVersion, processing: "allowed" },
        expectedSelectionVersion,
      );
    },
    async submit(quote: Ticket, consent: boolean) {
      if (!consent) throw new SocialApiError("FORBIDDEN", 403);
      if (Date.parse(quote.expiresAt) <= Date.now())
        throw new SocialApiError("QUOTE_EXPIRED");
      const {
        operationId,
        quoteId,
        purpose,
        resource,
        expectedSelectionVersion,
      } = quote;
      const path =
        purpose === "prepare"
          ? `briefs/${segment(resource)}/preparations`
          : purpose === "validate" || purpose === "recovery_prepare"
            ? `revisions/${segment(resource)}/${purpose === "validate" ? "validations" : "recovery-preparations"}`
            : "runs";
      const run = await request(path, statusSchema, {
        operationId,
        quoteId,
        consent,
        expectedSelectionVersion,
      });
      if (
        run.operationId !== operationId ||
        run.purpose !== purpose ||
        run.variants ||
        run.setId
      )
        throw new SocialApiError("CONTEXT_STALE");
      return run;
    },
    async status(operationId: string): Promise<Run> {
      const state = await request(
        `runs/${segment(operationId)}`,
        z.union([supersededRunSchema, statusSchema]),
      );
      if (state.operationId !== operationId)
        throw new SocialApiError("CONTEXT_STALE");
      if ("superseded" in state) return state;
      if (
        state.phase === "completed" &&
        (state.purpose === "full" || state.purpose === "refine")
      ) {
        const variants = state.variants ?? [];
        if (
          !state.setId ||
          variants.length !== (state.purpose === "full" ? 3 : 1) ||
          Object.keys(state.checks).length !== variants.length ||
          variants.some((v) => !Object.hasOwn(state.checks, v.revisionId)) ||
          !matchesHead(
            variants[0].selection,
            variants,
            state.purpose === "full",
          ) ||
          new Set(variants.map((v) => v.slot)).size !== variants.length ||
          new Set(variants.map((v) => v.variantId)).size !== variants.length ||
          new Set(variants.map((v) => v.revisionId)).size !== variants.length ||
          variants.some(
            (v) =>
              v.selection.setId !== state.setId ||
              !sameSelection(v.selection, variants[0].selection),
          )
        )
          throw new SocialApiError("CONTEXT_STALE");
      } else if (state.setId || state.variants)
        throw new SocialApiError("CONTEXT_STALE");
      return state;
    },
    async cancel(run: Run) {
      const next = await request(
        `runs/${segment(run.operationId)}/cancel`,
        statusSchema,
        {
          version: run.version,
        },
      );
      if (
        next.operationId !== run.operationId ||
        next.purpose !== run.purpose ||
        next.version < run.version ||
        next.variants ||
        next.setId
      )
        throw new SocialApiError("CONTEXT_STALE");
      return next;
    },
    async select(
      setId: string,
      revisionId: string,
      expectedSelectionVersion: number,
    ) {
      const saved = await request(
        `draft-sets/${segment(setId)}/selection`,
        revisionSchema,
        {
          ...mutation(),
          revisionId,
          expectedSelectionVersion,
        },
      );
      if (
        saved.setId !== setId ||
        saved.selection.setId !== setId ||
        saved.revisionId !== revisionId ||
        saved.selection.revisionId !== revisionId ||
        saved.selection.variantId !== saved.variantId ||
        saved.selection.version !== expectedSelectionVersion + 1
      )
        throw new SocialApiError("SELECTION_CONFLICT");
      return saved;
    },
    edit(variant: Variant, body: string, expectedSelectionVersion: number) {
      return request(
        `variants/${segment(variant.variantId)}`,
        revisionSchema,
        {
          ...mutation(),
          revisionId: variant.revisionId,
          body,
          expectedSelectionVersion,
        },
        "PATCH",
      );
    },
    adopt(
      variant: Pick<Variant, "variantId" | "revisionId">,
      contextId: string,
      expectedSelectionVersion: number,
      operationId = mutation().operationId,
    ) {
      return request(
        `variants/${segment(variant.variantId)}/context-adoption`,
        revisionSchema,
        {
          operationId,
          revisionId: variant.revisionId,
          contextId,
          expectedSelectionVersion,
        },
      );
    },
    read(variantId: string) {
      return request(
        `variants/${segment(variantId)}`,
        revisionSchema.extend({
          body: z.string(),
          contextId: id,
          accepted: z.boolean(),
          validation: z
            .object({ id, state: id, warningIds: z.array(id) })
            .nullable(),
        }),
      );
    },
    accept(revisionId: string, expectedSelectionVersion: number) {
      return request(
        `revisions/${segment(revisionId)}/accept`,
        revisionSchema.extend({ accepted: z.literal(true) }),
        { ...mutation(), expectedSelectionVersion, acknowledgements: [] },
      );
    },
    async output(
      action: "copy" | "export",
      selection: Selection,
      expected: string,
    ) {
      const { text } = await request(
        `draft-sets/${segment(selection.setId)}/${action}`,
        z.object({ text: z.string() }),
        {
          ...mutation(),
          revisionId: selection.revisionId,
          expectedSelectionVersion: selection.version,
        },
      );
      if (text !== expected) throw new SocialApiError("SELECTION_CONFLICT");
      current();
      if (action === "copy") {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          throw new SocialApiError("CLIPBOARD_FAILED");
        }
      } else {
        const url = URL.createObjectURL(
          new Blob([text], { type: "text/plain;charset=utf-8" }),
        );
        const link = document.createElement("a");
        link.download = "social-post.txt";
        link.href = url;
        link.click();
        const revoke = URL.revokeObjectURL.bind(URL);
        setTimeout(() => revoke(url), 1000);
      }
      current();
    },
  };
}
