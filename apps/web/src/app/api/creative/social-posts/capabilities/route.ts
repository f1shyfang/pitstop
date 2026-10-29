import { auth } from "@clerk/nextjs/server";
import { createSocialCapabilities } from "@/modules/creative/social-posts/presentation/capabilities";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = createSocialCapabilities(async () => (await auth()).userId);
