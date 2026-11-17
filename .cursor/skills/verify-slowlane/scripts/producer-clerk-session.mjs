import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Standalone fixture setup has no Next request store. Authenticate the actual
// browser-issued session through Clerk's backend SDK, then let production
// requireActor resolve that principal from the owned native database.
const require = createRequire(
  path.join(
    process.env.VERIFY_TOOLS_DIR ||
      path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        "../../../../.slowlane/e2e-tools",
      ),
    "package.json",
  ),
);
const { createClerkClient } = require("@clerk/backend");
const clerk = createClerkClient({
  secretKey: process.env.CLERK_SECRET_KEY,
  publishableKey: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
});

export async function auth() {
  const origin = new URL(process.env.APP_ORIGIN);
  const token = process.env.VERIFY_PRODUCER_SESSION_TOKEN;
  if (
    !["127.0.0.1", "localhost"].includes(origin.hostname) ||
    !process.env.CLERK_SECRET_KEY?.startsWith("sk_test_") ||
    !token
  )
    throw Error("Producer setup requires the isolated Clerk test session.");
  const state = await clerk.authenticateRequest(
    new Request(origin, {
      headers: { authorization: `Bearer ${token}`, origin: origin.origin },
    }),
    { authorizedParties: [origin.origin], acceptsToken: "session_token" },
  );
  if (!state.isSignedIn)
    throw Error("Producer setup Clerk session authentication failed.");
  const session = state.toAuth();
  const current = await clerk.sessions.getSession(session.sessionId);
  if (
    current.status !== "active" ||
    current.userId !== session.userId ||
    !Number.isFinite(current.expireAt) ||
    current.expireAt <= Date.now()
  )
    throw Error("Producer setup requires its current active Clerk session.");
  return session;
}

export async function currentUser() {
  const session = await auth();
  return clerk.users.getUser(session.userId);
}

export async function clerkClient() {
  return clerk;
}
