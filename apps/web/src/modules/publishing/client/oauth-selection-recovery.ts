import { z } from "zod";

const revision = z
  .string()
  .regex(/^[1-9][0-9]{0,15}$/u)
  .refine((value) => BigInt(value) <= BigInt("9000000000000000"));
export const candidatePage = z.object({
  status: z.literal("selecting").optional(),
  flowId: z.uuid(),
  revision,
  candidates: z
    .array(
      z.object({
        providerSubject: z.string().min(1).max(256),
        displayName: z.string().min(1).max(200),
        handle: z.string().max(200).nullable(),
        capabilities: z
          .record(z.string(), z.boolean())
          .refine((value) => Object.keys(value).length <= 8),
      }),
    )
    .max(100)
    .refine(
      (items) =>
        new Set(items.map((item) => item.providerSubject)).size ===
        items.length,
    ),
});
export const startReceipt = z.object({
  flowId: z.uuid().transform((value) => value.toLowerCase()),
  authorizationUrl: z.string().min(1),
});
export const selectedReceipt = z.object({
  status: z.literal("complete"),
  accountId: z.uuid(),
});
export type OAuthCandidates = z.infer<typeof candidatePage>;
export type SelectionIntent = Readonly<{
  flowId: string;
  kind: "select" | "cancel";
  summary: string;
  body: string;
  outcome: "pending" | "uncertain" | "conflict";
}>;
export function connectionReturn(search: string): {
  flowId: string | null;
  notice: string | null;
} {
  const params = new URLSearchParams(search);
  const flows = params.getAll("publishingFlow"),
    results = params.getAll("publishingConnection");
  if (
    flows.length > 1 ||
    results.length > 1 ||
    (flows.length && results.length) ||
    (flows.length && !z.uuid().safeParse(flows[0]).success) ||
    (results.length && !["denied", "no_accounts"].includes(results[0]))
  )
    return {
      flowId: null,
      notice:
        "The connection return link is invalid. Check current accounts and unfinished authorizations.",
    };
  return {
    flowId: flows[0]?.toLowerCase() ?? null,
    notice:
      results[0] === "denied"
        ? "The return link reports authorization was declined. Check current accounts and unfinished authorizations; this link does not confirm their status."
        : results[0] === "no_accounts"
          ? "The return link reports no eligible accounts were offered. Check current accounts and unfinished authorizations; this link does not confirm their status."
          : null,
  };
}
export function clearConnectionReturn() {
  const url = new URL(window.location.href);
  url.searchParams.delete("publishingFlow");
  url.searchParams.delete("publishingConnection");
  window.history.replaceState(
    {},
    "",
    `${url.pathname}${url.search}${url.hash}`,
  );
}

/** Shared synchronous write fence and inventory read invalidation; contains no OAuth credentials. */
export type OAuthWriteGuard = { current: { busy: boolean; epoch: number } };
