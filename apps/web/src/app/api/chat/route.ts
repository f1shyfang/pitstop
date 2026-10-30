import { auth } from "@clerk/nextjs/server";
import { chatRepository } from "@/lib/chat-composition";
import { chatLibrary } from "@/lib/chat-library";
import { createChatHandler } from "@/modules/chat/handler";

export const runtime = "nodejs";
export const maxDuration = 60;
export const POST = createChatHandler(
  async () => (await auth()).userId,
  () => chatRepository,
  chatLibrary,
);
