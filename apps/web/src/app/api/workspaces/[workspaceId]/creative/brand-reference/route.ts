import {
  creativeUnavailableResponse,
  getCreativeRuntime,
} from "@/modules/creative/infrastructure/runtime";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function GET(request: Request) {
  return (
    getCreativeRuntime()?.generation.GETBrandReference(request) ??
    creativeUnavailableResponse()
  );
}
