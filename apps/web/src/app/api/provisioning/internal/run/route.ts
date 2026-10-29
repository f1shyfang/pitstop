import { IdentityError } from "@/lib/api/errors";
import { identityRoute } from "@/lib/api/route";
import { runProvisioningJobs } from "@/modules/provisioning/presentation/runtime";

export async function POST(request: Request) {
  return identityRoute(async (req) => {
    const contentLength = Number(req.headers.get("content-length") ?? 0);
    if (contentLength > 4_096)
      throw new IdentityError(
        "VALIDATION_ERROR",
        "Runner request is too large.",
        413,
      );
    const contentType = req.headers
      .get("content-type")
      ?.split(";")[0]
      .trim()
      .toLowerCase();
    if (contentType !== "application/json")
      throw new IdentityError("VALIDATION_ERROR", "Use application/json.", 415);
    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      throw new IdentityError(
        "VALIDATION_ERROR",
        "Runner request must be valid JSON.",
      );
    }
    return runProvisioningJobs(req, raw);
  })(request);
}
