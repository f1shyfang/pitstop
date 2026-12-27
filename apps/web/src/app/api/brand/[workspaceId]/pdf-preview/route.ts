import { z } from "zod";
import { conflict, IdentityError, notFound } from "@/lib/api/errors";
import {
  guardBinaryMutation,
  identityRoute,
  readBinaryBody,
} from "@/lib/api/route";
import { pdfLimit } from "@/modules/brand/domain/pdf-kit";
import { extractPdf } from "@/modules/brand/infrastructure/pdf-extractor";
import { getBrandComposition } from "@/modules/brand/presentation/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ workspaceId: string }> };
const binary = { contentType: "application/pdf", maxBytes: pdfLimit };
const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);

function enabled(request: Request, workspaceId: string) {
  const origin = new URL(request.url);
  const app = URL.parse(process.env.APP_ORIGIN ?? "");
  const database = URL.parse(process.env.DATABASE_URL ?? "");
  return (
    process.env.NODE_ENV === "development" &&
    z.uuid().safeParse(workspaceId).success &&
    process.env.BRAND_PDF_WORKSPACE_ID === workspaceId &&
    app &&
    app.origin === process.env.APP_ORIGIN &&
    loopback.has(app.hostname) &&
    // NextRequest rewrites loopback IPs to localhost. Keep the actual Host
    // pinned to the configured address and require the same scheme and port.
    (request.headers.get("host") ?? origin.host) === app.host &&
    origin.protocol === app.protocol &&
    origin.port === app.port &&
    (origin.hostname === app.hostname || origin.hostname === "localhost") &&
    database &&
    ["postgresql:", "postgres:"].includes(database.protocol) &&
    loopback.has(database.hostname) &&
    !database.search
  );
}

async function snapshot(request: Request, workspaceId: string) {
  const { identity, service } = getBrandComposition();
  return identity.withAuthorizedRead(
    request,
    workspaceId,
    "member",
    async (tx, context) => {
      if (context.workspaceId !== workspaceId) throw notFound();
      const profile = await service.getProfile(context.workspaceId, tx);
      return { actor: context.actor.userId, revision: profile.revision };
    },
  );
}

export async function GET(request: Request, context: Context) {
  return identityRoute(async () => {
    const { workspaceId } = await context.params;
    if (!enabled(request, workspaceId)) return { available: false };
    await snapshot(request, workspaceId);
    return { available: true };
  })(request);
}

export async function POST(request: Request, context: Context) {
  return identityRoute(async () => {
    const { workspaceId } = await context.params;
    if (!enabled(request, workspaceId)) throw notFound();
    guardBinaryMutation(request, binary);
    if (request.headers.get("X-Brand-Pdf-Rights") !== "confirmed")
      throw new IdentityError(
        "FORBIDDEN",
        "Confirm rights to process this document.",
      );
    const before = await snapshot(request, workspaceId);
    if (request.headers.get("X-Brand-Revision") !== String(before.revision))
      throw conflict();
    const content = await readBinaryBody(request, binary);
    const candidates = await extractPdf(content, request.signal);
    // Parsing runs outside the membership transaction. Re-authorize before
    // returning any private text. Saving requires a separate Brand mutation.
    const after = await snapshot(request, workspaceId);
    if (before.actor !== after.actor || !enabled(request, workspaceId))
      throw notFound();
    if (before.revision !== after.revision) throw conflict();
    return { workspaceId, revision: after.revision, candidates };
  })(request);
}
