import { postAdvertisingCampaignWithPilot } from "@/modules/advertising/presentation/campaign-capacity-handlers";
import { getCampaigns } from "@/modules/advertising/presentation/routes";

export const runtime = "nodejs";
export const GET = getCampaigns;
export const POST = postAdvertisingCampaignWithPilot;
