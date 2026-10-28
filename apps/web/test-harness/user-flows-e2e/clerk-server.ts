import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import {
  assertHarnessEnvironment,
  isHarnessRequested,
} from "./guard.mjs";
import {
  USER_FLOWS_SUBJECT_COOKIE,
  userFlowsSubject,
  type UserFlowsSubject,
} from "./subjects";

function assertLocalHarness() {
  if (!isHarnessRequested(process.env)) {
    throw new Error("Synthetic Clerk modules require the explicit local harness opt-in.");
  }
  assertHarnessEnvironment(process.env);
}

async function requestSubject(): Promise<UserFlowsSubject | null> {
  assertLocalHarness();
  const cookieStore = await cookies();
  const subjectCookies = cookieStore.getAll(USER_FLOWS_SUBJECT_COOKIE);
  if (subjectCookies.length !== 1) return null;
  return userFlowsSubject(subjectCookies[0]?.value);
}

export async function auth() {
  const subject = await requestSubject();
  return {
    userId: subject?.clerkUserId ?? null,
    sessionId: subject?.sessionId ?? null,
    orgId: null,
    orgRole: null,
    orgSlug: null,
    has: () => false,
    redirectToSignIn: async () => {
      throw new Error("Synthetic Clerk auth does not implement live redirects.");
    },
    redirectToSignUp: async () => {
      throw new Error("Synthetic Clerk auth does not implement live redirects.");
    },
    protect: async () => {
      if (!subject) throw new Error("Synthetic actor is signed out.");
      return subject;
    },
  };
}

export async function currentUser() {
  return (await requestSubject())?.profile ?? null;
}

export async function clerkClient() {
  assertLocalHarness();
  return {
    users: {
      getUser: async (clerkUserId: string) => {
        const subject = ["owner", "member", "outsider"]
          .map((name) => userFlowsSubject(name))
          .find((candidate) => candidate?.clerkUserId === clerkUserId);
        if (!subject) {
          throw new Error("No synthetic Clerk user exists for this subject.");
        }
        return subject.profile;
      },
    },
  };
}

export function clerkMiddleware() {
  assertLocalHarness();
  return async (_request: NextRequest) => NextResponse.next();
}
