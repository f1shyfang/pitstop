import type { Context } from "../domain/model";

export function contextForScoringFromSnapshot(
  snapshot: Pick<Context, "briefSnapshot" | "prospectSnapshot" | "facts">,
  forbiddenInferences: readonly string[],
) {
  return {
    sender: snapshot.briefSnapshot.sender,
    offer: snapshot.briefSnapshot.offer,
    recipient: snapshot.prospectSnapshot,
    tone: snapshot.briefSnapshot.tone,
    outcome: snapshot.briefSnapshot.cta,
    confirmedFacts: snapshot.facts
      .filter((fact) => fact.classification === "confirmed")
      .map(({ subject, attribute, text }) => ({
        subject,
        attribute: attribute ?? "",
        text,
      })),
    forbiddenInferences,
  };
}
