import { socialCommand } from "@/modules/creative/social-posts/presentation/commands";
export const runtime = "nodejs";
export const GET = socialCommand("brief");
export const PATCH = socialCommand("edit");
