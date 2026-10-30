import { auth } from "@clerk/nextjs/server";
import { chatRepository } from "@/lib/chat-composition";
import { chatLibrary } from "@/lib/chat-library";
import { createHistoryHandler } from "@/modules/chat/http";

export const runtime = "nodejs";
const handle = createHistoryHandler({
  user: async () => (await auth()).userId,
  repository: () => chatRepository,
  library: chatLibrary,
});
export const GET = (request: Request) => handle(request);
export const POST = (request: Request) => handle(request);
