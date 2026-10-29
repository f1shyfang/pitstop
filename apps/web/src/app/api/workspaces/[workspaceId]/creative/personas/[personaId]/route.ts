import {
  creativeUnavailableResponse,
  getCreativeRuntime,
} from "@/modules/creative/infrastructure/runtime";

export const runtime = "nodejs";

export function GET(
  request: Request,
  context: { params: Promise<{ personaId: string }> },
) {
  return (
    getCreativeRuntime()?.media.personas.GET(request, context) ??
    creativeUnavailableResponse()
  );
}

export function PATCH(
  request: Request,
  context: { params: Promise<{ personaId: string }> },
) {
  return (
    getCreativeRuntime()?.media.personas.PATCH(request, context) ??
    creativeUnavailableResponse()
  );
}

export function DELETE(
  request: Request,
  context: { params: Promise<{ personaId: string }> },
) {
  const handlers = getCreativeRuntime()?.media.personas as
    | {
        DELETE?: (
          request: Request,
          context: { params: Promise<{ personaId: string }> },
        ) => Promise<Response>;
      }
    | undefined;
  return handlers?.DELETE?.(request, context) ?? creativeUnavailableResponse();
}
