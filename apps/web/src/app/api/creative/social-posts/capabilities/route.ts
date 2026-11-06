import { handleSocialPostRequest } from "@/modules/creative/social-posts/presentation/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = (request: Request) =>
  handleSocialPostRequest(request, ["capabilities"]);
