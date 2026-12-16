import {
  creativeUnavailableResponse,
  getCreativeRuntime,
} from "@/modules/creative/infrastructure/runtime";
export const runtime = "nodejs";
export function GET(
  request: Request,
  context: { params: Promise<{ workspaceId: string; mediaId: string }> },
) {
  return (
    getCreativeRuntime()?.media.mediaItem.GET(request, context) ??
    creativeUnavailableResponse()
  );
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ workspaceId: string; mediaId: string }> },
) {
  const { mediaId } = await context.params;
  return (
    getCreativeRuntime()?.generatedOutputDeletion(request, mediaId) ??
    creativeUnavailableResponse()
  );
}
