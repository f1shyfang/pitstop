import {
  creativeUnavailableResponse,
  getCreativeRuntime,
} from "@/modules/creative/infrastructure/runtime";

export const runtime = "nodejs";

export function GET(request: Request) {
  return (
    getCreativeRuntime()?.media.sets.GET(request) ??
    creativeUnavailableResponse()
  );
}

export function POST(request: Request) {
  return (
    getCreativeRuntime()?.media.sets.POST(request) ??
    creativeUnavailableResponse()
  );
}
