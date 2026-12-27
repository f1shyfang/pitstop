import {
  isUuid,
  requireObject,
  requireUuid,
  validateObjective,
} from "./contracts";

export type ProposalDraft = {
  objectiveText?: string;
  audienceId?: string;
  angleIds?: string[];
};
export type RelayProposal = {
  id: string;
  version: number;
  state: "proposed" | "accepted" | "rejected" | "superseded";
  acceptedCampaignId: string | null;
  draft: ProposalDraft;
};

// Only these bounded draft fields may cross the model, storage and UI boundaries.
export function proposalDraft(value: unknown): ProposalDraft {
  const raw = requireObject(value);
  const draft: ProposalDraft = {};
  if (
    Object.keys(raw).some(
      (key) => !["objectiveText", "audienceId", "angleIds"].includes(key),
    )
  )
    throw Error("Invalid proposal fields");
  if (raw.objectiveText !== undefined) {
    draft.objectiveText = validateObjective(raw.objectiveText);
    if (
      [...draft.objectiveText].some(
        (char) => /^[\uD800-\uDFFF]$/u.test(char) || char === "\0",
      )
    )
      throw Error("Invalid proposal text");
  }
  if (raw.audienceId !== undefined)
    draft.audienceId = requireUuid(raw.audienceId, "audienceId").toLowerCase();
  if (raw.angleIds !== undefined) {
    if (
      !Array.isArray(raw.angleIds) ||
      raw.angleIds.length > 50 ||
      (!draft.audienceId && raw.angleIds.length)
    )
      throw Error("Invalid proposal selection");
    draft.angleIds = raw.angleIds.map((id) =>
      requireUuid(id, "angleId").toLowerCase(),
    );
    if (new Set(draft.angleIds).size !== draft.angleIds.length)
      throw Error("Duplicate proposal angle");
  }
  if (!draft.objectiveText && !draft.audienceId) throw Error("Empty proposal");
  return draft;
}

export function relayProposal(value: unknown): RelayProposal {
  const row = requireObject(value);
  const { id, version, state, acceptedCampaignId } = row;
  if (
    !isUuid(id) ||
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    (state !== "proposed" &&
      state !== "accepted" &&
      state !== "rejected" &&
      state !== "superseded") ||
    (state === "accepted"
      ? !isUuid(acceptedCampaignId)
      : acceptedCampaignId !== null)
  )
    throw Error("The campaign proposal could not be verified.");
  return {
    id,
    version,
    state,
    acceptedCampaignId:
      typeof acceptedCampaignId === "string" ? acceptedCampaignId : null,
    draft: proposalDraft(row.draft),
  };
}
