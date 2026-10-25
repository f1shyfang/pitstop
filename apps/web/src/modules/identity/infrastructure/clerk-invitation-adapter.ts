import "server-only";
import { IdentityError } from "@/lib/api/errors";
export type ClerkInvitationInput = {
  emailAddress: string;
  redirectUrl: string;
  expiresInDays: number;
  timeoutMs?: number;
};
export type ClerkInvitationResult = { invitationId: string };
export type Fetcher = typeof fetch;
export class ClerkInvitationError extends Error {
  constructor(
    readonly outcome: "failed" | "unknown",
    message: string,
  ) {
    super(message);
    this.name = "ClerkInvitationError";
  }
}
export function isClerkInvitationConfigured(): boolean {
  return Boolean(
    process.env.CLERK_SECRET_KEY &&
      process.env.INVITATION_DELIVERY === "clerk" &&
      process.env.CLERK_WORKSPACE_INVITES_VERIFIED === "true",
  );
}
export async function sendClerkInvitation(
  input: ClerkInvitationInput,
  transport: Fetcher = fetch,
): Promise<ClerkInvitationResult> {
  const apiKey = process.env.CLERK_SECRET_KEY;
  if (!isClerkInvitationConfigured())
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
      signal: AbortSignal.timeout(
        Math.max(1, Math.min(10_000, input.timeoutMs ?? 10_000)),
      ),
    });
  } catch {
    throw new ClerkInvitationError(
      "unknown",
      "Invitation provider outcome is unknown.",
    );
  }
  if (!response.ok) {
    if (response.status >= 400 && response.status < 500)
      throw new ClerkInvitationError(
        "failed",
        "Invitation provider rejected delivery.",
      );
    throw new ClerkInvitationError(
      "unknown",
      "Invitation provider outcome is unknown.",
    );
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ClerkInvitationError(
      "unknown",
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
    throw new ClerkInvitationError(
      "unknown",
      "Invitation provider response was invalid.",
    );
  return { invitationId: id };
}
