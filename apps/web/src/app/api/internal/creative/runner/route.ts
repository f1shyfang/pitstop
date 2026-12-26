import {
  creativeUnavailableResponse,
  getCreativeRuntime,
} from "@/modules/creative/infrastructure/runtime";

export const runtime = "nodejs";
export const maxDuration = 120;

export function POST(request: Request) {
  return getCreativeRuntime()?.runner(request) ?? creativeUnavailableResponse();
}
