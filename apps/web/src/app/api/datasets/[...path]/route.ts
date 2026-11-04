import { auth } from "@clerk/nextjs/server";
import { datasetService } from "@/lib/dataset-composition";
import { createDatasetHandler } from "@/modules/datasets/handler";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";
const handle = createDatasetHandler({
  service: datasetService,
  user: async () => (await auth()).userId,
});
async function route(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  return handle(request, (await context.params).path);
}

export {
  route as GET,
  route as POST,
  route as PUT,
  route as PATCH,
  route as DELETE,
};
