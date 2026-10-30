import { auth } from "@clerk/nextjs/server";
import { chatRepository } from "@/lib/chat-composition";
import { createHistoryHandler } from "@/modules/chat/http";

export const runtime = "nodejs";
const handle = createHistoryHandler({
  user: async () => (await auth()).userId,
  repository: () => chatRepository,
});
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return handle(request, (await context.params).id);
}
