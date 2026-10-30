/** Read-only gate for the exact in-progress Clerk test email-code verification. */
export function isPreparedClerkEmailCode({
  expectedIdentifier,
  expectedAttemptId,
}) {
  if (typeof expectedIdentifier !== "string" || expectedIdentifier.length === 0)
    return false;
  if (typeof expectedAttemptId !== "string" || expectedAttemptId.length === 0)
    return false;

  const signIn = globalThis.Clerk?.client?.signIn;
  if (!signIn || typeof signIn !== "object") return false;
  if (
    signIn.id !== expectedAttemptId ||
    signIn.identifier !== expectedIdentifier
  )
    return false;
  if (
    signIn.status !== "needs_client_trust" &&
    signIn.status !== "needs_second_factor"
  )
    return false;

  const verification = signIn.secondFactorVerification;
  if (!verification || typeof verification !== "object") return false;
  if (
    verification.strategy !== "email_code" ||
    verification.status !== "unverified"
  )
    return false;
  if (verification.error !== null) return false;
  if (
    !(verification.expireAt instanceof Date) ||
    verification.expireAt.getTime() <= Date.now()
  )
    return false;

  return true;
}
