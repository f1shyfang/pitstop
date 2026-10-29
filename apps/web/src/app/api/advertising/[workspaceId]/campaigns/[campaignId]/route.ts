import {
  deleteCampaign,
  getCampaignRoute,
  putCampaign,
} from "@/modules/advertising/presentation/routes";

export const runtime = "nodejs";
export const GET = getCampaignRoute;
export const PUT = putCampaign;
export const DELETE = deleteCampaign;
