import { requireServiceCapability } from "@/lib/jobs/service";
import {
  creativeUnavailableResponse,
  getCreativeRuntime,
} from "@/modules/creative/infrastructure/runtime";
import { sharedIdentityErrorResponse } from "@/modules/creative/presentation/http-utils";

export const runtime = "nodejs";
export const maxDuration = 90;

export async function POST(request: Request) {
  try {
    requireServiceCapability(request, "creative.jobs.run");
    const recovery = getCreativeRuntime()?.media.recovery;
    if (!recovery) return creativeUnavailableResponse();
    return Response.json(await recovery.run({ limit: 1 }));
  } catch (error) {
    return (
      sharedIdentityErrorResponse(error) ??
      Response.json({ error: "Media recovery failed." }, { status: 503 })
    );
  }
}
