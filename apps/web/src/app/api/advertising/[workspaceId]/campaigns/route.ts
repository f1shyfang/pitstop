import {
  getCampaigns,
  postCampaign,
} from "@/modules/advertising/presentation/routes";

export const runtime = "nodejs";
export const GET = getCampaigns;
export const POST = postCampaign;
