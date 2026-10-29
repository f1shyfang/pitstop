import {
  creativeUnavailableResponse,
  getCreativeRuntime,
} from "@/modules/creative/infrastructure/runtime";

export const runtime = "nodejs";

export function POST(
  request: Request,
  context: { params: Promise<{ personaId: string }> },
) {
  return (
    getCreativeRuntime()?.media.personas.confirmBase(request, context) ??
    creativeUnavailableResponse()
  );
}
