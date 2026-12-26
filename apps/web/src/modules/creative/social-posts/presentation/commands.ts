import "server-only";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation } from "@/lib/api/route";
import { requireActor } from "@/lib/auth/actor";
import { getDb } from "@/lib/db";
import { BillingError } from "@/modules/billing/domain/contracts";
import {
  type Command,
  commands,
  executeSocialCommand,
} from "../application/commands";
import { SocialPostError } from "../domain/contracts";

function reply(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      Vary: "Cookie",
    },
  });
}
async function payload(req: Request) {
  if (req.method === "GET") {
    const params = new URL(req.url).searchParams;
    if (params.size !== 1)
      throw new IdentityError("VALIDATION_ERROR", "Invalid query.");
    return Object.fromEntries(params);
  }
  guardMutation(req);
  const reader = req.body?.getReader();
  if (!reader) throw new IdentityError("VALIDATION_ERROR", "Missing request.");
  const decoder = new TextDecoder();
  let bytes = 0,
    text = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 16384) {
      await reader.cancel();
      throw new IdentityError("VALIDATION_ERROR", "Request too large.", 413);
    }
    text += decoder.decode(value, { stream: true });
  }
  try {
    return JSON.parse(text + decoder.decode());
  } catch {
    throw new IdentityError("VALIDATION_ERROR", "Invalid request.");
  }
}
export function socialCommand(action: Command) {
  return async (
    request: Request,
    context: { params: Promise<{ id?: string }> },
  ) => {
    try {
      const data = commands[action].parse(await payload(request));
      const id =
        z
          .string()
          .min(1)
          .max(200)
          .optional()
          .parse((await context.params).id) ?? "";
      const result = await getDb().transaction(async (tx) => {
        const actor = await requireActor({ tx });
        return executeSocialCommand(
          tx,
          { workspaceId: data.workspaceId, actor },
          action,
          id,
          data,
        );
      });
      return reply(result);
    } catch (error) {
      if (error instanceof IdentityError || error instanceof SocialPostError)
        return reply({ error: { code: error.code } }, error.status);
      if (error instanceof z.ZodError)
        return reply({ error: { code: "VALIDATION_ERROR" } }, 400);
      if (error instanceof BillingError)
        return reply(
          { error: { code: error.code } },
          error.code === "FORBIDDEN" ? 403 : 409,
        );
      return reply({ error: { code: "FOUNDATION_UNAVAILABLE" } }, 503);
    }
  };
}
