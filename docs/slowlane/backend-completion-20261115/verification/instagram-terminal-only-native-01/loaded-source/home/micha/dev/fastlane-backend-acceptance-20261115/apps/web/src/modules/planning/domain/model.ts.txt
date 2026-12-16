export type CampaignState = "draft" | "review" | "approved" | "archived";
export type CampaignChannel = "organic" | "paid" | "both";
export type CampaignFormat = "mix" | "video" | "slideshow";
export type CampaignPace = "daily" | "twice_daily" | "three_weekly";

export type CampaignDraft = {
  id: string;
  workspaceId: string;
  version: number;
  state: CampaignState;
  audienceId: string | null;
  objectiveText: string | null;
  objectiveVersion: number | null;
  audienceSnapshot: { label: string; version: number } | null;
  angleIds: string[];
  accountRefs: Array<{
    kind: "organic" | "paid";
    id: string;
    sourceVersion: string;
  }>;
  channel: CampaignChannel | null;
  format: CampaignFormat | null;
  pace: CampaignPace | null;
  spokenCaptions: boolean | null;
  currentStep: number;
  reviewBriefId: string | null;
  archivedAt: string | null;
};

export type AngleSnapshot = {
  id: string;
  name: string;
  description: string;
  provenance: "manual" | "provider";
  active: boolean;
};

export type BriefSnapshot = {
  schemaVersion: 1;
  objective: { text: string; version: number };
  audience: { id: string; label: string; version: number };
  angles: Array<
    Pick<AngleSnapshot, "id" | "name" | "description" | "provenance">
  >;
  accounts: CampaignDraft["accountRefs"];
  channel: CampaignChannel;
  format: CampaignFormat;
  pace: CampaignPace;
  spokenCaptions: boolean;
};

export type BriefReadyContext = {
  objective: { text: string; version: number } | null;
  audience: {
    id: string;
    label: string;
    version: number;
    active: boolean;
  } | null;
  angles: AngleSnapshot[];
  accountStatus: ReadonlyMap<
    string,
    { connected: boolean; usable: boolean; sourceVersion: string }
  >;
};

export class CampaignValidationError extends Error {
  constructor(readonly reasons: string[]) {
    super(reasons.join(" "));
    this.name = "CampaignValidationError";
  }
}

export function assertCampaignReady(
  campaign: CampaignDraft,
  context: BriefReadyContext,
): void {
  const reasons: string[] = [];
  if (!campaign.objectiveText?.trim()) reasons.push("A goal is required.");
  if (
    !campaign.audienceId ||
    !context.audience?.active ||
    context.audience.id !== campaign.audienceId
  ) {
    reasons.push("Choose an active audience.");
  }
  if (!campaign.channel) reasons.push("Choose where the campaign runs.");
  if (!campaign.format) reasons.push("Choose a format.");
  if (!campaign.pace) reasons.push("Choose a pace.");
  if (campaign.spokenCaptions === null)
    reasons.push("Choose spoken captions on or off.");

  const selected = campaign.angleIds.map((id) =>
    context.angles.find((angle) => angle.id === id),
  );
  if (
    selected.length < 5 ||
    new Set(campaign.angleIds).size !== campaign.angleIds.length ||
    selected.some((angle) => !angle?.active || !angle.description.trim()) ||
    new Set(
      selected.map(
        (angle) =>
          angle &&
          angle.name
            .normalize("NFKC")
            .trim()
            .replace(/\s+/gu, " ")
            .toLocaleLowerCase("und"),
      ),
    ).size !== selected.length
  ) {
    reasons.push("Choose five distinct active angles with descriptions.");
  }

  const requiredKinds =
    campaign.channel === "both"
      ? ["organic", "paid"]
      : campaign.channel
        ? [campaign.channel]
        : [];
  for (const kind of requiredKinds) {
    const accounts = campaign.accountRefs.filter(
      (account) => account.kind === kind,
    );
    if (!accounts.length) {
      reasons.push(`Choose a connected ${kind} account.`);
      continue;
    }
    if (
      accounts.some((account) => {
        const latest = context.accountStatus.get(`${kind}:${account.id}`);
        return !latest?.connected || !latest.usable;
      })
    )
      reasons.push(`A selected ${kind} account is unavailable.`);
  }
  if (reasons.length) throw new CampaignValidationError(reasons);
}

export function createBriefSnapshot(
  campaign: CampaignDraft,
  context: BriefReadyContext,
): BriefSnapshot {
  assertCampaignReady(campaign, context);
  const audience = context.audience!;
  return {
    schemaVersion: 1,
    objective: {
      text: campaign.objectiveText!,
      version: campaign.objectiveVersion ?? context.objective?.version ?? 1,
    },
    audience: {
      id: audience.id,
      label: audience.label,
      version: audience.version,
    },
    angles: campaign.angleIds.map((id) => {
      const angle = context.angles.find((candidate) => candidate.id === id)!;
      return {
        id: angle.id,
        name: angle.name,
        description: angle.description,
        provenance: angle.provenance,
      };
    }),
    accounts: campaign.accountRefs,
    channel: campaign.channel!,
    format: campaign.format!,
    pace: campaign.pace!,
    spokenCaptions: campaign.spokenCaptions!,
  };
}

export function assertCampaignTransition(
  campaign: CampaignDraft,
  action: "review" | "approve" | "revise" | "archive",
  briefId?: string,
): void {
  const allowed: Record<typeof action, boolean> = {
    review: campaign.state === "draft",
    approve: campaign.state === "review" && campaign.reviewBriefId === briefId,
    revise: campaign.state === "review" || campaign.state === "approved",
    archive: campaign.state !== "archived",
  };
  if (!allowed[action])
    throw new Error(`Cannot ${action} a ${campaign.state} campaign.`);
}

export function assertExpectedVersion(actual: number, expected: number): void {
  if (!Number.isInteger(expected) || expected !== actual) {
    throw new Error("VERSION_CONFLICT");
  }
}
