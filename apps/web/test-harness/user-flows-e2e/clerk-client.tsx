"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  USER_FLOWS_SUBJECT_COOKIE,
  userFlowsSubject,
  type UserFlowsSubject,
} from "./subjects";

const subjectChangedEvent = "slowlane-user-flows-subject-change";

type AuthState = Readonly<{
  subject: UserFlowsSubject | null;
  setSubject(subject: UserFlowsSubject | null): void;
}>;

const AuthContext = createContext<AuthState>({
  subject: null,
  setSubject: () => undefined,
});

function readSubjectFromCookie(): UserFlowsSubject | null {
  if (typeof document === "undefined") return null;
  const cookieValue = document.cookie
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${USER_FLOWS_SUBJECT_COOKIE}=`));
  if (cookieValue.length !== 1) return null;
  const cookieParts = cookieValue[0]?.split("=") ?? [];
  if (cookieParts.length !== 2) return null;
  const encodedValue = cookieParts[1];
  if (encodedValue === undefined) return null;
  try {
    return userFlowsSubject(decodeURIComponent(encodedValue));
  } catch {
    return null;
  }
}

export function ClerkProvider({ children }: { children: ReactNode }) {
  const [subject, setSubject] = useState<UserFlowsSubject | null>(null);

  useEffect(() => {
    const syncSubject = () => setSubject(readSubjectFromCookie());
    syncSubject();
    window.addEventListener(subjectChangedEvent, syncSubject);
    return () => window.removeEventListener(subjectChangedEvent, syncSubject);
  }, []);

  const value = useMemo(() => ({ subject, setSubject }), [subject]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const { subject } = useContext(AuthContext);
  return {
    isLoaded: true,
    isSignedIn: subject !== null,
    userId: subject?.clerkUserId ?? null,
    sessionId: subject?.sessionId ?? null,
  };
}

export function useClerk() {
  const { setSubject } = useContext(AuthContext);
  const signOut = useCallback(async () => {
    document.cookie = `${USER_FLOWS_SUBJECT_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
    setSubject(null);
    window.dispatchEvent(new Event(subjectChangedEvent));
  }, [setSubject]);
  return { signOut };
}

export function SignInButton({ children }: { children: ReactNode }) {
  return (
    <span data-synthetic-clerk-widget="sign-in-button" title="Select an actor in the local browser harness">
      {children}
    </span>
  );
}

export function UserProfile() {
  return (
    <section aria-label="Synthetic Clerk profile widget">
      <p>Profile settings are simulated by the local user-flow harness.</p>
    </section>
  );
}

export function SignIn() {
  return (
    <section aria-label="Synthetic Clerk sign-in">
      <h1>Local test sign-in</h1>
      <p>
        Browser tests select one of the seeded local actors. This harness does
        not create or verify a live identity-provider session.
      </p>
    </section>
  );
}

export function SignUp() {
  return (
    <section aria-label="Synthetic Clerk sign-up">
      <h1>Local test sign-up</h1>
      <p>
        Account creation is controlled by the local test database and its
        seeded actors.
      </p>
    </section>
  );
}
