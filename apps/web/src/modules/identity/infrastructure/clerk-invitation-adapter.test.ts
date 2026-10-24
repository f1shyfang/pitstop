import { afterEach, describe, expect, it, vi } from "vitest";
import { sendClerkInvitation } from "./clerk-invitation-adapter";

const oldSecret = process.env.CLERK_SECRET_KEY,
  oldEnabled = process.env.CLERK_INVITATION_DELIVERY_ENABLED;
afterEach(() => {
  if (oldSecret === undefined) delete process.env.CLERK_SECRET_KEY;
  else process.env.CLERK_SECRET_KEY = oldSecret;
  if (oldEnabled === undefined)
    delete process.env.CLERK_INVITATION_DELIVERY_ENABLED;
  else process.env.CLERK_INVITATION_DELIVERY_ENABLED = oldEnabled;
});
describe("Clerk invitation adapter", () => {
  it("sends the actual Clerk Backend contract and validates the provider result", async () => {
    process.env.CLERK_SECRET_KEY = "test_secret_never_sent";
    process.env.CLERK_INVITATION_DELIVERY_ENABLED = "true";
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ id: "inv_test_123" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    const result = await sendClerkInvitation(
      {
        emailAddress: "person@example.test",
        redirectUrl: "https://app.example.test/invitations/accept#token=abc",
        expiresInDays: 40,
      },
      transport,
    );
    expect(result).toEqual({ invitationId: "inv_test_123" });
    const [url, init] = transport.mock.calls[0];
    expect(url).toBe("https://api.clerk.com/v1/invitations");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      email_address: "person@example.test",
      expires_in_days: 14,
      ignore_existing: true,
      notify: true,
    });
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer test_secret_never_sent",
    );
  });
  it("stays disabled without an explicit delivery gate and classifies network ambiguity", async () => {
    process.env.CLERK_SECRET_KEY = "test_secret_never_sent";
    delete process.env.CLERK_INVITATION_DELIVERY_ENABLED;
    await expect(
      sendClerkInvitation(
        {
          emailAddress: "a@b.co",
          redirectUrl: "https://x.test",
          expiresInDays: 2,
        },
        vi.fn(),
      ),
    ).rejects.toThrow("not configured");
    process.env.CLERK_INVITATION_DELIVERY_ENABLED = "true";
    await expect(
      sendClerkInvitation(
        {
          emailAddress: "a@b.co",
          redirectUrl: "https://x.test",
          expiresInDays: 2,
        },
        vi.fn().mockRejectedValue(new Error("timeout")),
      ),
    ).rejects.toThrow("unknown");
  });
});
