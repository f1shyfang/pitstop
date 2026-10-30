import "server-only";
import { clerkClient } from "@clerk/nextjs/server";
import { IdentityError } from "@/lib/api/errors";

const MAX_CONCURRENCY = 4;
const LOOKUP_WAIT_MS = 5_000;
const TOTAL_WAIT_MS = 10_000;

type UserLookup = (subject: string) => Promise<unknown>;
type UserLookupAcquirer = () => Promise<UserLookup>;

function unavailable(): IdentityError {
  return new IdentityError(
    "PROVIDER_UNAVAILABLE",
    "Invitation member verification is unavailable.",
  );
}

function normalizeProfileEmail(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized))
    throw unavailable();
  return normalized;
}

function verifiedEmailMatch(profile: unknown, subject: string, email: string) {
  if (typeof profile !== "object" || profile === null) throw unavailable();
  const user = profile as { id?: unknown; emailAddresses?: unknown };
  if (user.id !== subject || !Array.isArray(user.emailAddresses))
    throw unavailable();

  let matched = false;
  for (const address of user.emailAddresses) {
    if (typeof address !== "object" || address === null) throw unavailable();
    const candidate = address as {
      emailAddress?: unknown;
      verification?: unknown;
    };
    if (typeof candidate.emailAddress !== "string") throw unavailable();
    const candidateEmail = normalizeProfileEmail(candidate.emailAddress);
    if (candidate.verification === null) continue;
    if (typeof candidate.verification !== "object") throw unavailable();
    const verification = candidate.verification as { status?: unknown };
    if (
      !["verified", "unverified", "transferable", "failed", "expired"].includes(
        verification.status as string,
      )
    )
      throw unavailable();
    if (verification.status === "verified" && candidateEmail === email)
      matched = true;
  }
  return matched;
}

/**
 * Builds a bounded reader for deterministic tests. Provider requests already
 * started cannot be cancelled by the Clerk SDK; this reader only bounds its
 * own wait and prevents late results from scheduling work or resuming callers.
 */
export function createBoundedClerkMemberEmailReader(
  acquireLookup: UserLookupAcquirer,
  limits: {
    lookupWaitMs?: number;
    totalWaitMs?: number;
    concurrency?: number;
  } = {},
) {
  const lookupWaitMs = limits.lookupWaitMs ?? LOOKUP_WAIT_MS;
  const totalWaitMs = limits.totalWaitMs ?? TOTAL_WAIT_MS;
  const concurrency = limits.concurrency ?? MAX_CONCURRENCY;

  return async function hasVerifiedMemberEmail(
    rawSubjects: readonly string[],
    normalizedEmail: string,
  ): Promise<boolean> {
    const subjects = [...new Set(rawSubjects.filter(Boolean))];
    if (subjects.length === 0) return false;

    let closed = false;
    let failure: IdentityError | undefined;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    let rejectFailure!: (error: IdentityError) => void;
    const failurePromise = new Promise<never>((_resolve, reject) => {
      rejectFailure = reject;
    });
    // A timeout/failure races every active worker and is always observed.
    void failurePromise.catch(() => undefined);

    const clearTimers = () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    };
    const fail = () => {
      if (closed) return;
      closed = true;
      failure = unavailable();
      clearTimers();
      rejectFailure(failure);
    };
    const startTimer = (delay: number, onExpire: () => void) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        onExpire();
      }, delay);
      timers.add(timer);
      return timer;
    };

    const overallTimer = startTimer(totalWaitMs, () => fail());
    const run = async () => {
      let lookup: UserLookup;
      try {
        lookup = await Promise.race([acquireLookup(), failurePromise]);
      } catch {
        fail();
        throw failure ?? unavailable();
      }

      let nextIndex = 0;
      let matched = false;
      const worker = async () => {
        while (!closed) {
          const index = nextIndex++;
          if (index >= subjects.length) return;
          const subject = subjects[index];
          if (subject === undefined) return;
          let lookupTimer: ReturnType<typeof setTimeout> | undefined;
          const timeout = new Promise<never>((_resolve, reject) => {
            lookupTimer = startTimer(lookupWaitMs, () => {
              fail();
              reject(unavailable());
            });
          });
          try {
            const profile = await Promise.race([
              Promise.resolve()
                .then(() => lookup(subject))
                .then((result) => {
                  if (closed) return undefined;
                  return verifiedEmailMatch(result, subject, normalizedEmail);
                })
                .catch((_error) => {
                  fail();
                  throw failure ?? unavailable();
                }),
              timeout,
              failurePromise,
            ]);
            if (profile === true && !closed) matched = true;
          } catch {
            fail();
            throw failure ?? unavailable();
          } finally {
            if (lookupTimer !== undefined) {
              clearTimeout(lookupTimer);
              timers.delete(lookupTimer);
            }
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(concurrency, subjects.length) }, () =>
          worker(),
        ),
      );
      if (closed) throw failure ?? unavailable();
      return matched;
    };

    try {
      return await Promise.race([run(), failurePromise]);
    } catch {
      throw failure ?? unavailable();
    } finally {
      closed = true;
      clearTimeout(overallTimer);
      timers.delete(overallTimer);
      clearTimers();
    }
  };
}

const readWithClerk = createBoundedClerkMemberEmailReader(async () => {
  const client = await clerkClient();
  return (subject) => client.users.getUser(subject);
});

export function hasVerifiedMemberEmail(
  subjects: readonly string[],
  normalizedEmail: string,
) {
  return readWithClerk(subjects, normalizedEmail);
}
