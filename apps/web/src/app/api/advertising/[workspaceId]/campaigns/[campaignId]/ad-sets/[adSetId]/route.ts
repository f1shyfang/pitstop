import {
  deleteAdSet,
  putAdSet,
} from "@/modules/advertising/presentation/routes";

export const runtime = "nodejs";
export const PUT = putAdSet;
export const DELETE = deleteAdSet;
