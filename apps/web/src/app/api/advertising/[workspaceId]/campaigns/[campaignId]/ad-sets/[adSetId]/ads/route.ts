import {
  getAdCreation,
  postAd,
} from "@/modules/advertising/presentation/routes";

export const runtime = "nodejs";
export const POST = postAd;

export const GET = getAdCreation;
