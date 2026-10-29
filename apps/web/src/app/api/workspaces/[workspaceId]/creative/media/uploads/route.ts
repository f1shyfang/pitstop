import {
  creativeUnavailableResponse,
  getCreativeRuntime,
} from "@/modules/creative/infrastructure/runtime";

export const runtime = "nodejs";

export function POST(request: Request) {
  return (
    getCreativeRuntime()?.media.uploads.POST(request) ??
    creativeUnavailableResponse()
  );
}
