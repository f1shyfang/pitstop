import { auth } from "@clerk/nextjs/server";
import { relayUsage } from "@/lib/relay-usage";
import { createUsageHandler } from "@/modules/chat/usage";

export const runtime = "nodejs";
export const GET = createUsageHandler({
  user: async () => (await auth()).userId,
  usage: relayUsage,
});
