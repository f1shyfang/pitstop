import { socialCommand } from "@/modules/creative/social-posts/presentation/commands";
export const runtime = "nodejs";
export const POST = socialCommand("create");
export const GET = socialCommand("defaults");
