import {
  creativeUnavailableResponse,
  getCreativeRuntime,
} from "@/modules/creative/infrastructure/runtime";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ setId: string }> },
) {
  const { setId } = await context.params;
  const url = new URL(request.url);
  url.searchParams.set("id", setId);
  return (
    getCreativeRuntime()?.media.sets.GET(new Request(url, request)) ??
    creativeUnavailableResponse()
  );
}

export function PATCH(
  request: Request,
  context: { params: Promise<{ setId: string }> },
) {
  return (
    getCreativeRuntime()?.media.sets.PATCH(request, context) ??
    creativeUnavailableResponse()
  );
}

export function DELETE(
  request: Request,
  context: { params: Promise<{ setId: string }> },
) {
  const handlers = getCreativeRuntime()?.media.sets as
    | {
        DELETE?: (
          request: Request,
          context: { params: Promise<{ setId: string }> },
        ) => Promise<Response>;
      }
    | undefined;
  return handlers?.DELETE?.(request, context) ?? creativeUnavailableResponse();
}
