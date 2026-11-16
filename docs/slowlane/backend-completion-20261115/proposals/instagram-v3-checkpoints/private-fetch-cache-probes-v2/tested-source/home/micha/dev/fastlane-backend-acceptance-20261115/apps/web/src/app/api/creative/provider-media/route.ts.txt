import { serveProviderMedia } from "@/modules/creative/infrastructure/provider-fetch-runtime";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = serveProviderMedia;
export const HEAD = serveProviderMedia;

function rejectMethod() {
  return new Response(null, {
    status: 405,
    headers: { "cache-control": "private, no-store", allow: "GET, HEAD" },
  });
}
export const POST = rejectMethod;
export const PUT = rejectMethod;
export const PATCH = rejectMethod;
export const DELETE = rejectMethod;
export const OPTIONS = rejectMethod;
