import {
  getAdSetCreation,
  postAdSet,
} from "@/modules/advertising/presentation/routes";

export const runtime = "nodejs";
export const POST = postAdSet;

export const GET = getAdSetCreation;
