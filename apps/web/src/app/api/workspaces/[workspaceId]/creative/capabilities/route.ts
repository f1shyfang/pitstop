import {
  creativeUnavailableResponse,
  getCreativeRuntime,
} from "@/modules/creative/infrastructure/runtime";

export const runtime = "nodejs";

export function GET(request: Request) {
  return (
    getCreativeRuntime()?.generation.GETCapabilities(request) ??
    creativeUnavailableResponse()
  );
}
