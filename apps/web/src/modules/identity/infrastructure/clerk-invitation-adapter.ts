import "server-only";
import { IdentityError } from "@/lib/api/errors";
export type ClerkInvitationInput = {
  emailAddress: string;
  redirectUrl: string;
  expiresInDays: number;
};
export type ClerkInvitationResult = { invitationId: string };
export type Fetcher = typeof fetch;
export async function sendClerkInvitation(
  input: ClerkInvitationInput,
  transport: Fetcher = fetch,
): Promise<ClerkInvitationResult> {
  const apiKey = process.env.CLERK_SECRET_KEY;
  if (!apiKey || process.env.CLERK_INVITATION_DELIVERY_ENABLED !== "true")
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "Invitation delivery is not configured.",
    );
  let response: Response;
  try {
    response = await transport("https://api.clerk.com/v1/invitations", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email_address: input.emailAddress,
        redirect_url: input.redirectUrl,
        expires_in_days: Math.min(14, Math.max(1, input.expiresInDays)),
        ignore_existing: true,
        notify: true,
      }),
    });
  } catch {
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "Invitation provider outcome is unknown.",
    );
  }
  if (!response.ok)
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "Invitation provider rejected delivery.",
    );
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "Invitation provider response was invalid.",
    );
  }
  const id =
    typeof payload === "object" &&
    payload !== null &&
    "id" in payload &&
    typeof payload.id === "string"
      ? payload.id
      : "";
  if (!id || id.length > 255)
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "Invitation provider response was invalid.",
    );
  return { invitationId: id };
}
