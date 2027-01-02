"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import type { BrandProfile } from "@/modules/brand/domain/model";
import {
  idempotencyKey,
  usePlanningFetch,
  usePlanningWorkspace,
} from "@/modules/planning/client/api";
import { useOrganicRecovery } from "@/modules/planning/client/organic-recovery";
import { AngleSuggestions } from "@/modules/planning/presentation/angle-suggestions";
import {
  CampaignResearchPanel,
  type ResearchReadiness,
} from "@/modules/planning/presentation/campaign-research-panel";
import { CalendarClient } from "@/modules/publishing/client/calendar-client";
import {
  type CampaignAccountRef,
  useCampaignAccounts,
} from "./campaign-accounts";
import { checkedGoal, GoalRecovery } from "./goal-recovery";
import {
  Button,
  Empty,
  Icon,
  Modal,
  PageHeader,
  Pills,
  Tabs,
  Toggle,
} from "./ui";

type Audience = { id: string; label: string; version: number; active: boolean };
type Campaign = {
  id: string;
  version: number;
  state: "draft" | "review" | "approved" | "archived";
  audienceId: string | null;
  objectiveText: string | null;
  channel: string | null;
  format: string | null;
  pace: string | null;
  spokenCaptions: boolean | null;
  currentStep: number;
  reviewBriefId: string | null;
  angleIds?: string[];
  accountRefs?: CampaignAccountRef[];
};
type PlanningAngle = {
  id: string;
  name: string;
  description: string;
  version: number;
  active: boolean;
  provenance?: "manual" | "provider";
};
type AngleListScope = {
  generation: number;
  workspaceId: string | null;
  campaignId: string;
  audienceId: string;
  epoch: number;
  mutationRevision: number;
};
type BriefSnapshot = {
  objective: { text: string; version: number };
  audience: { id: string; label: string; version: number };
  angles: Array<{
    id: string;
    name: string;
    description: string;
    provenance: "manual" | "provider";
  }>;
  accounts: Array<{
    kind: "organic" | "paid";
    id: string;
    sourceVersion: string;
  }>;
  channel: string;
  format: string;
  pace: string;
  spokenCaptions: boolean;
};
type PlanningBrief = {
  id: string;
  campaignId: string;
  revision: number;
  sourceCampaignVersion: number;
  schemaVersion: number;
  snapshot: BriefSnapshot;
  createdAt: string;
};
type AngleEditState = {
  id: string;
  expectedVersion: number;
  name: string;
  description: string;
  scope: AngleListScope;
  retry: { payload: string; key: string } | null;
};
type AngleArchiveState = {
  id: string;
  name: string;
  expectedVersion: number;
  scope: AngleListScope;
  retryKey: string;
};
type AnglePageRequest = {
  cursor: string | null;
  mode: "replace" | "append" | "refresh";
};

function mergeAngleRows(
  first: PlanningAngle[],
  second: PlanningAngle[],
): PlanningAngle[] {
  const rows = new Map<string, PlanningAngle>();
  for (const angle of [...first, ...second]) {
    const previous = rows.get(angle.id);
    if (!previous || previous.version < angle.version)
      rows.set(angle.id, angle);
  }
  return [...rows.values()];
}

function refreshAngleRows(
  current: PlanningAngle[],
  refreshed: PlanningAngle[],
  cursor: string | null,
): PlanningAngle[] {
  const byId = new Map(refreshed.map((angle) => [angle.id, angle]));
  const currentIds = new Set(current.map((angle) => angle.id));
  const updatedCurrent = current.map((angle) => byId.get(angle.id) ?? angle);
  const newRows = refreshed.filter((angle) => !currentIds.has(angle.id));
  return cursor === null
    ? mergeAngleRows(refreshed, updatedCurrent)
    : [...updatedCurrent, ...newRows];
}

function angleScopeKey(scope: AngleListScope): string {
  return JSON.stringify([
    scope.generation,
    scope.workspaceId,
    scope.campaignId,
    scope.audienceId,
    scope.epoch,
    scope.mutationRevision,
  ]);
}

export function Strategy({
  path,
  notify,
}: {
  path: string;
  notify: (s: string) => void;
}) {
  const planningFetch = usePlanningFetch();
  const readAudiences = usePlanningFetch("resource-denied");
  const canManageAudiences = useWorkspace().selectedWorkspace?.role === "owner";
  const { generation, workspaceId, isCurrent } = usePlanningWorkspace();
  const generationRef = useRef(generation);
  const loadSequenceRef = useRef(0);
  const audienceWriteEpochRef = useRef(0);
  const router = useRouter();
  const [goal, setGoal] = useState("");
  const [goalVersion, setGoalVersion] = useState<number | null>(null);
  const [goalReady, setGoalReady] = useState(false);
  const [modal, setModal] = useState("");
  const [audiencesList, setAudiencesList] = useState<Audience[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [audienceLoadError, setAudienceLoadError] = useState("");
  const [campaignLoadError, setCampaignLoadError] = useState("");
  const [goalLoadError, setGoalLoadError] = useState("");
  const [starting, setStarting] = useState(false);
  const startIntent = useRef<{ audienceId: string; key: string } | null>(null);
  const [newAudience, setNewAudience] = useState("");
  const load = useCallback(async () => {
    const requestGeneration = generation;
    const requestSequence = ++loadSequenceRef.current;
    const audienceWriteEpochAtStart = audienceWriteEpochRef.current;
    setLoading(true);
    setGoalReady(false);
    setAudienceLoadError("");
    setCampaignLoadError("");
    setGoalLoadError("");
    const [objective, audiencePage, campaignPage] = await Promise.allSettled([
      planningFetch<unknown>("/api/planning/objective").then((value) =>
        checkedGoal(value, workspaceId),
      ),
      readAudiences<{ items: Audience[] }>("/api/planning/audiences"),
      planningFetch<{ items: Campaign[] }>("/api/planning/campaigns"),
    ]);
    if (
      !isCurrent(requestGeneration) ||
      requestSequence !== loadSequenceRef.current
    )
      return;
    if (objective.status === "fulfilled") {
      setGoal(objective.value.text);
      setGoalVersion(objective.value.version);
      setGoalReady(true);
    } else setGoalLoadError("Workspace goal could not load.");
    if (audienceWriteEpochAtStart === audienceWriteEpochRef.current) {
      if (audiencePage.status === "fulfilled")
        setAudiencesList(audiencePage.value.items);
      else setAudienceLoadError("Audiences are unavailable right now.");
    }
    if (campaignPage.status === "fulfilled")
      setCampaigns(campaignPage.value.items);
    else setCampaignLoadError("Campaign drafts could not load.");
    setLoading(false);
  }, [generation, workspaceId, isCurrent, planningFetch, readAudiences]);
  useEffect(() => {
    if (generationRef.current === generation) return;
    generationRef.current = generation;
    setGoal("");
    setGoalVersion(null);
    setGoalReady(false);
    setAudiencesList([]);
    setCampaigns([]);
    setAudienceLoadError("");
    setCampaignLoadError("");
    setGoalLoadError("");
  }, [generation]);
  useEffect(() => {
    setStarting(false);
    startIntent.current = null;
    if (path === "/strategy" || path === "/strategy/new") void load();
  }, [path, load]);
  useEffect(
    () => () => {
      loadSequenceRef.current += 1;
    },
    [],
  );

  const addAudience = async () => {
    if (loading) return;
    const requestGeneration = generation;
    try {
      const audience = await planningFetch<Audience>(
        "/api/planning/audiences",
        {
          method: "POST",
          headers: { "Idempotency-Key": idempotencyKey() },
          body: JSON.stringify({ label: newAudience }),
        },
      );
      if (!isCurrent(requestGeneration)) return;
      audienceWriteEpochRef.current += 1;
      setAudienceLoadError("");
      setAudiencesList((current) =>
        current.some((item) => item.id === audience.id)
          ? current
          : [...current, audience],
      );
      setNewAudience("");
    } catch (cause) {
      if (!isCurrent(requestGeneration)) return;
      notify(
        cause instanceof Error ? cause.message : "Audience could not be added.",
      );
    }
  };

  const archiveAudience = async (audience: Audience) => {
    const requestGeneration = generation;
    try {
      await planningFetch(`/api/planning/audiences/${audience.id}/archive`, {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey() },
        body: JSON.stringify({ expectedVersion: audience.version }),
      });
      if (!isCurrent(requestGeneration)) return;
      audienceWriteEpochRef.current += 1;
      setAudiencesList((current) =>
        current.map((item) =>
          item.id === audience.id ? { ...item, active: false } : item,
        ),
      );
    } catch (cause) {
      if (!isCurrent(requestGeneration)) return;
      notify(
        cause instanceof Error
          ? cause.message
          : "Audience could not be archived.",
      );
    }
  };

  const startCampaign = async (audienceId: string) => {
    if (starting) return;
    setStarting(true);
    // Retry a lost response with the same key until the user leaves this entry.
    if (startIntent.current?.audienceId !== audienceId)
      startIntent.current = { audienceId, key: idempotencyKey() };
    const intent = startIntent.current;
    try {
      const campaign = await planningFetch<Campaign>(
        "/api/planning/campaigns",
        {
          method: "POST",
          headers: { "Idempotency-Key": intent.key },
          body: JSON.stringify({ audienceId }),
        },
      );
      if (isCurrent(generation) && startIntent.current === intent)
        router.push(`/strategy/campaign/${campaign.id}`);
    } catch (cause) {
      if (!isCurrent(generation) || startIntent.current !== intent) return;
      setStarting(false);
      notify(
        cause instanceof Error ? cause.message : "Campaign could not start.",
      );
    }
  };

  if (path.startsWith("/strategy/campaign/"))
    return (
      <Planner
        key={`${path}:${workspaceId}:${generation}`}
        campaignId={path.split("/")[3] ?? ""}
        notify={notify}
      />
    );
  if (path.endsWith("/plan"))
    return (
      <AudienceCampaignStart
        audienceId={path.split("/")[2] ?? ""}
        start={startCampaign}
        starting={starting}
      />
    );
  const audienceEditor = canManageAudiences ? (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void addAudience();
      }}
    >
      <label>
        New audience
        <input
          value={newAudience}
          disabled={loading}
          onChange={(event) => setNewAudience(event.target.value)}
          required
          maxLength={120}
        />
      </label>
      <Button type="submit" disabled={loading}>
        Add audience
      </Button>
    </form>
  ) : !loading &&
    !audienceLoadError &&
    !audiencesList.some((audience) => audience.active) ? (
    <p>Ask the workspace owner to add an audience.</p>
  ) : null;
  if (path === "/strategy/new")
    return (
      <>
        <PageHeader title="New campaign" />
        <p className="muted">
          Choose an audience to begin. Drafts stay unapproved until you submit
          them for review.
        </p>
        <section className="surface first-campaign">
          <h2>Your audiences</h2>
          {loading ? (
            <p>Loading audiences…</p>
          ) : audienceLoadError ? (
            <p role="alert">{audienceLoadError}</p>
          ) : (
            audiencesList
              .filter((item) => item.active)
              .map((audience) => (
                <div className="info-row" key={audience.id}>
                  <strong>{audience.label}</strong>
                  <Button
                    disabled={starting}
                    onClick={() => void startCampaign(audience.id)}
                  >
                    Plan for this audience
                  </Button>
                </div>
              ))
          )}
          {audienceEditor}
        </section>
      </>
    );

  return (
    <>
      <PageHeader title="Strategy" />
      {path === "/strategy" && (
        <>
          <div className="goal-summary">
            <span>Goal</span> {goal || "Add a workspace goal"}{" "}
            <Button
              className="compact"
              disabled={!goalReady}
              onClick={() => setModal("goal")}
            >
              Change
            </Button>
          </div>
          <Button
            className="compact avatar-count"
            onClick={() => setModal("audiences")}
          >
            {audiencesList.length} audiences
          </Button>
        </>
      )}
      <Tabs
        current={path}
        items={[
          ["Campaigns", "/strategy"],
          ["Calendar", "/strategy/calendar"],
        ]}
      />
      {path.endsWith("calendar") ? (
        <Calendar />
      ) : (
        <section className="surface first-campaign">
          <div className="inline">
            <h2>Campaign drafts</h2>
            <Button className="dark" href="/strategy/new">
              New campaign
            </Button>
          </div>
          <p>Saving a draft does not approve or schedule it.</p>
          {loading ? (
            <p>Loading campaigns…</p>
          ) : campaignLoadError ? (
            <p role="alert">{campaignLoadError}</p>
          ) : campaigns.length ? (
            campaigns.map((campaign) => (
              <Link
                className="info-row"
                href={`/strategy/campaign/${campaign.id}`}
                key={campaign.id}
              >
                <span>
                  <strong>
                    {campaign.objectiveText || "Untitled campaign"}
                  </strong>
                  <small>
                    {campaign.state} · version {campaign.version}
                  </small>
                </span>
                <Icon name="chevron" size={18} />
              </Link>
            ))
          ) : (
            <Empty
              title="No campaign drafts yet"
              description="Start a draft for one of your active audiences."
            />
          )}
          {goalLoadError && (
            <p role="status">
              {goalLoadError}{" "}
              <Button disabled={loading} onClick={() => void load()}>
                Retry goal load
              </Button>
            </p>
          )}
        </section>
      )}
      <GoalRecovery
        open={modal === "goal"}
        initial={{ text: goal, version: goalVersion }}
        ready={goalReady}
        path={path}
        onClose={() =>
          setModal((current) => (current === "goal" ? "" : current))
        }
        onCurrent={(current) => {
          setGoal(current.text);
          setGoalVersion(current.version);
        }}
        notify={notify}
      />
      {modal === "audiences" && (
        <Modal title="Your audiences" drawer onClose={() => setModal("")}>
          <p>
            Audiences are managed by Intelligence and linked to campaign drafts
            by stable ID.
          </p>
          {audienceLoadError && <p role="alert">{audienceLoadError}</p>}
          {audiencesList.map((audience) => (
            <div className="info-row" key={audience.id}>
              <strong>{audience.label}</strong>
              {audience.active && (
                <div className="inline">
                  <Button href={`/strategy/${audience.id}/plan`}>
                    Start campaign
                  </Button>
                  {canManageAudiences && (
                    <Button onClick={() => void archiveAudience(audience)}>
                      Archive
                    </Button>
                  )}
                </div>
              )}
            </div>
          ))}
          {audienceEditor}
        </Modal>
      )}
    </>
  );
}

function AudienceCampaignStart({
  audienceId,
  start,
  starting,
}: {
  audienceId: string;
  start: (id: string) => Promise<void>;
  starting: boolean;
}) {
  return (
    <section className="surface section-space">
      <h2>Start a campaign</h2>
      <p>Start with this audience and save a draft as you plan.</p>
      <Button
        className="dark"
        disabled={starting}
        onClick={() => void start(audienceId)}
      >
        Open planner
      </Button>
    </section>
  );
}

function Calendar() {
  return <CalendarClient />;
}
function Planner({
  campaignId,
  notify,
}: {
  campaignId: string;
  notify: (s: string) => void;
}) {
  // A switched workspace or an archived audience can make an individual
  // resource unavailable. Recheck membership without remounting that route.
  const readResource = usePlanningFetch("resource-denied");
  const planningFetch = usePlanningFetch();
  const { request: workspaceRequest } = useWorkspaceApi();
  const { generation, workspaceId, isCurrent } = usePlanningWorkspace();
  const generationRef = useRef(generation);
  const angleRequestRevisionRef = useRef(0);
  const angleInFlightRevisionRef = useRef<number | null>(null);
  const angleScopeEpochRef = useRef(0);
  const angleMutationRevisionRef = useRef(0);
  const pendingAngleIdRef = useRef<string | null>(null);
  const mountedRef = useRef(false);
  const angleListScopeRef = useRef<AngleListScope | null>(null);
  const briefRequestRevisionRef = useRef(0);
  const router = useRouter();
  const [researchLocked, setResearchLocked] = useState(false);
  const [readiness, setReadiness] = useState<ResearchReadiness | null>(null);
  const researchLockRef = useRef(false);
  const setResearchLock = useCallback((locked: boolean) => {
    researchLockRef.current = locked;
    setResearchLocked(locked);
  }, []);
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [audiencesList, setAudiencesList] = useState<Audience[]>([]);
  const [angles, setAngles] = useState<PlanningAngle[]>([]);
  const anglesRef = useRef<PlanningAngle[]>([]);
  const knownAngleVersionsRef = useRef(new Map<string, PlanningAngle>());
  const anglePageCursorByIdRef = useRef(new Map<string, string | null>());
  const angleVersionConflictIdsRef = useRef(new Set<string>());
  const [nextAngleCursor, setNextAngleCursor] = useState<string | null>(null);
  const [anglesLoading, setAnglesLoading] = useState(false);
  const [loadedAngleScopeKey, setLoadedAngleScopeKey] = useState<string | null>(
    null,
  );
  const [angleLoadError, setAngleLoadError] = useState("");
  const [failedAngleRequest, setFailedAngleRequest] =
    useState<AnglePageRequest | null>(null);
  const [editingAngle, setEditingAngle] = useState<AngleEditState | null>(null);
  const [archiveAngle, setArchiveAngle] = useState<AngleArchiveState | null>(
    null,
  );
  const [pendingAngleId, setPendingAngleId] = useState<string | null>(null);
  const [angleMutationError, setAngleMutationError] = useState<{
    id: string;
    message: string;
    conflict: boolean;
  } | null>(null);
  const [brief, setBrief] = useState<PlanningBrief | null>(null);
  const [briefLoadError, setBriefLoadError] = useState("");
  const [briefLoading, setBriefLoading] = useState(false);
  anglesRef.current = angles;
  const accounts = useCampaignAccounts(campaign?.state === "draft");
  const {
    channel,
    references: accountRefs,
    restore: restoreAccounts,
  } = accounts;
  const [objective, setObjective] = useState("");
  const [step, setStep] = useState(1);
  const [angleName, setAngleName] = useState("");
  const [angleDescription, setAngleDescription] = useState("");
  const [format, setFormat] = useState("");
  const [pace, setPace] = useState("");
  const [captions, setCaptions] = useState<boolean | null>(null);
  const [audienceId, setAudienceId] = useState("");
  const [angleIds, setAngleIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [transitioning, setTransitioning] = useState(false);
  const transitionPending = useRef(false);
  const [error, setError] = useState("");
  const activeScopeRef = useRef({
    generation,
    workspaceId,
    campaignId,
    audienceId,
  });
  activeScopeRef.current = { generation, workspaceId, campaignId, audienceId };
  const draftFields = (source: Campaign) =>
    JSON.stringify([
      source.audienceId ?? "",
      source.objectiveText ?? "",
      source.angleIds ?? [],
      source.accountRefs?.map((ref) => [ref.kind, ref.id, ref.sourceVersion]) ??
        [],
      source.channel ?? "",
      source.format ?? "",
      source.pace ?? "",
      source.spokenCaptions,
      source.currentStep,
    ]);
  const researchDirty =
    Boolean(
      editingAngle ||
        archiveAngle ||
        angleName.trim() ||
        angleDescription.trim(),
    ) ||
    (campaign
      ? draftFields(campaign) !==
        draftFields({
          ...campaign,
          audienceId,
          objectiveText: objective,
          angleIds,
          accountRefs,
          channel,
          format,
          pace,
          spokenCaptions: captions,
          currentStep: step,
        })
      : false);
  const labels = [
    "Angles",
    "Where it runs",
    "Accounts",
    "Format and pace",
    "Review",
  ];

  const recovery = useOrganicRecovery();
  const [restored, setRestored] = useState(false);
  const organic =
    campaign?.state === "draft" &&
    campaign.channel === "organic" &&
    channel === "organic";
  const formatChanged = organic && format !== (campaign.format ?? "");
  const paceChanged = organic && pace !== (campaign.pace ?? "");
  const captionsChanged =
    organic && captions !== null && captions !== campaign.spokenCaptions;
  const hasChoices = formatChanged || paceChanged || captionsChanged;
  useLayoutEffect(() => {
    if (!isCurrent(generation)) return;
    if (!campaign) {
      if (recovery.current?.campaignId !== campaignId) recovery.current = null;
      return;
    }
    recovery.current = hasChoices
      ? {
          campaignId,
          format: formatChanged ? format : undefined,
          pace: paceChanged ? pace : undefined,
          captions: captionsChanged ? captions : undefined,
        }
      : null;
  }, [
    campaign,
    campaignId,
    recovery,
    generation,
    isCurrent,
    hasChoices,
    formatChanged,
    format,
    paceChanged,
    pace,
    captionsChanged,
    captions,
  ]);

  const applyCampaign = useCallback(
    (loaded: Campaign, fallbackObjective = "", discard = false) => {
      const edits =
        !discard &&
        loaded.state === "draft" &&
        loaded.channel === "organic" &&
        recovery.current?.campaignId === loaded.id
          ? recovery.current
          : null;
      if (!edits) recovery.current = null;
      setRestored(Boolean(edits));
      setCampaign(loaded);
      setStep(edits ? 4 : loaded.currentStep);
      setObjective(loaded.objectiveText ?? fallbackObjective);
      setAudienceId(loaded.audienceId ?? "");
      setAngleIds(loaded.angleIds ?? []);
      restoreAccounts(loaded.channel ?? "", loaded.accountRefs ?? []);
      setFormat(edits?.format ?? loaded.format ?? "");
      setPace(edits?.pace ?? loaded.pace ?? "");
      setCaptions(edits?.captions ?? loaded.spokenCaptions);
    },
    [restoreAccounts, recovery],
  );
  const detailRevision = useRef(0);
  const load = useCallback(async () => {
    const revision = ++detailRevision.current;
    const current = () =>
      detailRevision.current === revision && isCurrent(generation);
    setBusy(true);
    setError("");
    try {
      const [campaignResult, audienceResult, goalResult] =
        await Promise.allSettled([
          readResource<Campaign>(`/api/planning/campaigns/${campaignId}`),
          readResource<{ items: Audience[] }>("/api/planning/audiences"),
          planningFetch<{ text: string } | null>("/api/planning/objective"),
        ]);
      if (!current()) return;
      if (campaignResult.status === "rejected") {
        const cause = campaignResult.reason;
        if (cause?.status === 403 || cause?.status === 404)
          recovery.current = null;
        throw cause;
      }
      const loaded = campaignResult.value;
      if (loaded.id !== campaignId) {
        recovery.current = null;
        throw new Error("The loaded campaign did not match this draft.");
      }
      if (audienceResult.status === "fulfilled")
        setAudiencesList(audienceResult.value.items);
      else setError("Audience details are unavailable right now.");
      applyCampaign(
        loaded,
        goalResult.status === "fulfilled" ? (goalResult.value?.text ?? "") : "",
      );
    } catch (cause) {
      if (current())
        setError(
          cause instanceof Error ? cause.message : "Campaign could not load.",
        );
    } finally {
      if (current()) setBusy(false);
    }
  }, [
    campaignId,
    planningFetch,
    readResource,
    applyCampaign,
    recovery,
    generation,
    isCurrent,
  ]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      detailRevision.current += 1;
      briefRequestRevisionRef.current += 1;
      angleRequestRevisionRef.current += 1;
    };
  }, []);
  const isAngleScopeCurrent = useCallback(
    (scope: AngleListScope) => {
      const current = angleListScopeRef.current;
      return (
        mountedRef.current &&
        isCurrent(scope.generation) &&
        activeScopeRef.current.generation === scope.generation &&
        activeScopeRef.current.workspaceId === scope.workspaceId &&
        activeScopeRef.current.campaignId === scope.campaignId &&
        activeScopeRef.current.audienceId === scope.audienceId &&
        current?.generation === scope.generation &&
        current.workspaceId === scope.workspaceId &&
        current.campaignId === scope.campaignId &&
        current.audienceId === scope.audienceId &&
        current.epoch === scope.epoch &&
        current.mutationRevision === scope.mutationRevision &&
        angleMutationRevisionRef.current === scope.mutationRevision
      );
    },
    [isCurrent],
  );
  const isAngleRequestCurrent = useCallback(
    (scope: AngleListScope, revision: number) =>
      isAngleScopeCurrent(scope) &&
      angleRequestRevisionRef.current === revision,
    [isAngleScopeCurrent],
  );
  const loadAnglePage = useCallback(
    async (
      cursor: string | null,
      mode: "replace" | "append" | "refresh",
      preserveCursor = false,
    ) => {
      if (!audienceId || !workspaceId) return null;
      const scope: AngleListScope = {
        generation,
        workspaceId,
        campaignId,
        audienceId,
        epoch: angleListScopeRef.current?.epoch ?? angleScopeEpochRef.current,
        mutationRevision:
          angleListScopeRef.current?.mutationRevision ??
          angleMutationRevisionRef.current,
      };
      if (!isAngleScopeCurrent(scope)) return null;
      const revision = ++angleRequestRevisionRef.current;
      angleInFlightRevisionRef.current = revision;
      setAnglesLoading(true);
      setAngleLoadError("");
      setFailedAngleRequest(null);
      const query = new URLSearchParams({ audienceId });
      if (cursor !== null) query.set("cursor", cursor);
      try {
        const result = await readResource<{
          items: PlanningAngle[];
          nextCursor: string | null;
        }>(`/api/planning/angles?${query.toString()}`);
        if (!isAngleRequestCurrent(scope, revision)) return null;
        const currentItems = result.items.map((angle) => {
          const known = knownAngleVersionsRef.current.get(angle.id);
          if (known && known.version >= angle.version) return known;
          knownAngleVersionsRef.current.set(angle.id, angle);
          return angle;
        });
        const merged =
          mode === "append"
            ? mergeAngleRows(anglesRef.current, currentItems)
            : mode === "refresh"
              ? refreshAngleRows(anglesRef.current, currentItems, cursor)
              : mergeAngleRows(anglesRef.current, currentItems);
        for (const angle of result.items)
          anglePageCursorByIdRef.current.set(angle.id, cursor);
        anglesRef.current = merged;
        setAngles(merged);
        if (!preserveCursor) setNextAngleCursor(result.nextCursor ?? null);
        setLoadedAngleScopeKey(angleScopeKey(scope));
        return result.items;
      } catch (cause) {
        if (!isAngleRequestCurrent(scope, revision)) return null;
        setAngleLoadError(
          cause instanceof Error ? cause.message : "Angles could not load.",
        );
        setFailedAngleRequest({ cursor, mode });
        return null;
      } finally {
        if (isAngleRequestCurrent(scope, revision)) {
          angleInFlightRevisionRef.current = null;
          setAnglesLoading(false);
        }
      }
    },
    [
      audienceId,
      campaignId,
      generation,
      isAngleRequestCurrent,
      isAngleScopeCurrent,
      readResource,
      workspaceId,
    ],
  );
  const invalidateAngleRequests = useCallback(() => {
    angleRequestRevisionRef.current += 1;
    angleInFlightRevisionRef.current = null;
    setAnglesLoading(false);
  }, []);
  const loadMoreAngles = () => {
    if (
      anglesLoading ||
      angleInFlightRevisionRef.current !== null ||
      nextAngleCursor === null
    )
      return;
    void loadAnglePage(nextAngleCursor, "append");
  };
  const retryAnglePage = () => {
    if (anglesLoading || angleInFlightRevisionRef.current !== null) return;
    if (failedAngleRequest) {
      void loadAnglePage(failedAngleRequest.cursor, failedAngleRequest.mode);
      return;
    }
    loadMoreAngles();
  };
  useEffect(() => {
    if (generationRef.current === generation) return;
    generationRef.current = generation;
    setCampaign(null);
    setAudiencesList([]);
    anglesRef.current = [];
    knownAngleVersionsRef.current.clear();
    anglePageCursorByIdRef.current.clear();
    setAngles([]);
    setNextAngleCursor(null);
    setLoadedAngleScopeKey(null);
    setAnglesLoading(false);
    setAngleLoadError("");
    setFailedAngleRequest(null);
    setObjective("");
    setError("");
    angleMutationRevisionRef.current += 1;
    angleVersionConflictIdsRef.current.clear();
    setEditingAngle(null);
    setArchiveAngle(null);
    setPendingAngleId(null);
    pendingAngleIdRef.current = null;
    setAngleMutationError(null);
    setBrief(null);
    setBriefLoadError("");
    setBriefLoading(false);
    briefRequestRevisionRef.current += 1;
  }, [generation]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const scope: AngleListScope = {
      generation,
      workspaceId,
      campaignId,
      audienceId,
      epoch: ++angleScopeEpochRef.current,
      mutationRevision: angleMutationRevisionRef.current,
    };
    angleListScopeRef.current = scope;
    invalidateAngleRequests();
    angleVersionConflictIdsRef.current.clear();
    anglesRef.current = [];
    knownAngleVersionsRef.current.clear();
    anglePageCursorByIdRef.current.clear();
    setAngles([]);
    setNextAngleCursor(null);
    setLoadedAngleScopeKey(null);
    setAngleLoadError("");
    setFailedAngleRequest(null);
    setEditingAngle(null);
    setArchiveAngle(null);
    setPendingAngleId(null);
    pendingAngleIdRef.current = null;
    setAngleMutationError(null);
    if (audienceId) void loadAnglePage(null, "replace");
    return () => {
      if (
        angleListScopeRef.current?.generation === scope.generation &&
        angleListScopeRef.current.workspaceId === scope.workspaceId &&
        angleListScopeRef.current.campaignId === scope.campaignId &&
        angleListScopeRef.current.audienceId === scope.audienceId &&
        angleListScopeRef.current.epoch === scope.epoch
      ) {
        angleListScopeRef.current = null;
        angleScopeEpochRef.current += 1;
      }
      angleRequestRevisionRef.current += 1;
      angleInFlightRevisionRef.current = null;
    };
  }, [
    audienceId,
    campaignId,
    generation,
    invalidateAngleRequests,
    loadAnglePage,
    workspaceId,
  ]);
  const fetchBriefSnapshot = useCallback(
    async (target: Campaign) => {
      if (!target.reviewBriefId) return;
      const requestRevision = ++briefRequestRevisionRef.current;
      const requestedBriefId = target.reviewBriefId;
      const requestedGeneration = generation;
      const requestedWorkspaceId = workspaceId;
      const requestedCampaignId = campaignId;
      setBrief(null);
      setBriefLoading(true);
      setBriefLoadError("");
      try {
        const result = await planningFetch<PlanningBrief>(
          `/api/planning/briefs/${encodeURIComponent(requestedBriefId)}`,
        );
        if (
          !mountedRef.current ||
          !isCurrent(requestedGeneration) ||
          activeScopeRef.current.generation !== requestedGeneration ||
          activeScopeRef.current.workspaceId !== requestedWorkspaceId ||
          activeScopeRef.current.campaignId !== requestedCampaignId ||
          briefRequestRevisionRef.current !== requestRevision ||
          result.id !== requestedBriefId ||
          result.campaignId !== target.id
        ) {
          if (
            mountedRef.current &&
            activeScopeRef.current.generation === requestedGeneration &&
            activeScopeRef.current.workspaceId === requestedWorkspaceId &&
            activeScopeRef.current.campaignId === requestedCampaignId &&
            briefRequestRevisionRef.current === requestRevision &&
            (result.id !== requestedBriefId || result.campaignId !== target.id)
          )
            setBriefLoadError(
              "The saved brief does not match this campaign revision.",
            );
          return;
        }
        setBrief(result);
      } catch (cause) {
        if (
          !mountedRef.current ||
          !isCurrent(requestedGeneration) ||
          activeScopeRef.current.generation !== requestedGeneration ||
          activeScopeRef.current.workspaceId !== requestedWorkspaceId ||
          activeScopeRef.current.campaignId !== requestedCampaignId ||
          briefRequestRevisionRef.current !== requestRevision
        )
          return;
        setBriefLoadError(
          cause instanceof Error
            ? cause.message
            : "The saved brief snapshot could not load.",
        );
      } finally {
        if (
          mountedRef.current &&
          isCurrent(requestedGeneration) &&
          activeScopeRef.current.generation === requestedGeneration &&
          activeScopeRef.current.workspaceId === requestedWorkspaceId &&
          activeScopeRef.current.campaignId === requestedCampaignId &&
          briefRequestRevisionRef.current === requestRevision
        )
          setBriefLoading(false);
      }
    },
    [campaignId, generation, isCurrent, planningFetch, workspaceId],
  );
  useEffect(() => {
    const target = campaign;
    if (
      !target ||
      (target.state !== "review" &&
        target.state !== "approved" &&
        target.state !== "archived")
    ) {
      briefRequestRevisionRef.current += 1;
      setBrief(null);
      setBriefLoadError("");
      setBriefLoading(false);
      return;
    }
    if (!target.reviewBriefId) {
      briefRequestRevisionRef.current += 1;
      setBrief(null);
      setBriefLoadError("");
      setBriefLoading(false);
      return;
    }
    void fetchBriefSnapshot(target);
    return () => {
      briefRequestRevisionRef.current += 1;
    };
  }, [campaign, fetchBriefSnapshot]);
  const retainPaid = accountRefs.some((ref) => ref.kind === "paid");
  const changedWithPaid =
    retainPaid && !accounts.sameSelection(campaign?.accountRefs ?? []);
  const save = async (
    nextStep = step,
    readAfterSave?: ResearchReadiness["readAfterSave"],
  ) => {
    const current = () =>
      mountedRef.current &&
      isCurrent(generation) &&
      activeScopeRef.current.workspaceId === workspaceId &&
      activeScopeRef.current.campaignId === campaignId;
    if (
      !campaign ||
      !current() ||
      changedWithPaid ||
      busy ||
      researchLockRef.current ||
      (transitionPending.current && !readAfterSave)
    )
      return false;
    setBusy(true);
    setError("");
    try {
      const saved = await planningFetch<Campaign>(
        `/api/planning/campaigns/${campaign.id}`,
        {
          method: "PATCH",
          headers: { "Idempotency-Key": idempotencyKey() },
          body: JSON.stringify({
            expectedVersion: campaign.version,
            audienceId: audienceId || null,
            objectiveText: objective || null,
            angleIds,
            // A legacy paid reference can be retained by omission. Planning
            // cannot validate a new paid binding.
            accountRefs: retainPaid ? undefined : accountRefs,
            channel: channel || null,
            format: format || null,
            pace: pace || null,
            spokenCaptions: captions,
            currentStep: nextStep,
          }),
        },
      );
      if (!current()) return null;
      const savedCampaign = {
        ...campaign,
        ...saved,
        angleIds,
        accountRefs,
        audienceId,
        objectiveText: objective,
        channel,
        format,
        pace,
        spokenCaptions: captions,
        currentStep: nextStep,
      };
      if (
        saved.id !== campaign.id ||
        !Number.isSafeInteger(saved.version) ||
        saved.version <= campaign.version
      )
        throw new Error(
          "The saved draft did not match this campaign. Reload the current campaign.",
        );
      const research = readAfterSave?.(saved.version, audienceId);
      recovery.current = null;
      setRestored(false);
      setCampaign(savedCampaign);
      if (nextStep !== step) setStep(nextStep);
      notify("Draft saved.");
      return { campaign: savedCampaign, research };
    } catch (cause) {
      if (!current()) return null;
      setError(
        hasChoices &&
          cause instanceof Error &&
          "status" in cause &&
          cause.status === 409
          ? "Campaign changed. Choose Reload current campaign to review your unsaved choices against the latest draft. Reloading the browser loses unsaved changes."
          : cause instanceof Error
            ? cause.message
            : "Draft could not save.",
      );
      return null;
    } finally {
      if (current()) setBusy(false);
    }
  };
  const readyForReview = Boolean(
    campaign &&
      (campaign.state !== "draft" || !accounts.needsReview) &&
      readiness &&
      readiness.campaignId === campaign.id &&
      readiness.version === campaign.version &&
      (!readiness.audienceId || readiness.audienceId === audienceId) &&
      !researchLocked &&
      !busy &&
      !transitioning &&
      !pendingAngleId,
  );
  const readyForApproval = Boolean(
    readyForReview &&
      readiness?.owner &&
      campaign?.state === "review" &&
      campaign.reviewBriefId &&
      !briefLoading &&
      !briefLoadError &&
      brief?.id === campaign.reviewBriefId &&
      brief.campaignId === campaign.id &&
      brief.sourceCampaignVersion + 1 === campaign.version,
  );
  const mutateTransition = async (
    action: "review" | "approve" | "revise" | "archive",
  ) => {
    if (!campaign || transitionPending.current || researchLockRef.current)
      return;
    if (
      (action === "review" &&
        (!readyForReview || campaign.state !== "draft")) ||
      (action === "approve" && !readyForApproval) ||
      ((action === "approve" || action === "review") && !readiness?.isCurrent())
    )
      return;
    transitionPending.current = true;
    setTransitioning(true);
    const requestGeneration = generation;
    const current = () =>
      mountedRef.current &&
      isCurrent(requestGeneration) &&
      activeScopeRef.current.workspaceId === workspaceId &&
      activeScopeRef.current.campaignId === campaign.id;
    try {
      let transitionFrom = campaign;
      let brandRef:
        | { kind: "current"; expectedKnowledgeRevision: number }
        | undefined;
      if (action === "review") {
        if (!readiness) return;
        const saved = await save(5, readiness.readAfterSave);
        if (!saved || !current() || !readiness.isCurrent()) return;
        transitionFrom = saved.campaign;
        const [profile, researchReady] = await Promise.all([
          workspaceRequest<Pick<BrandProfile, "workspaceId" | "revision">>(
            "/api/brand/:workspaceId/profile",
          ),
          saved.research,
        ]);
        if (!current() || !readiness.isCurrent()) return;
        if (!researchReady)
          throw new Error(
            "Your draft was saved. Check the latest campaign research before submitting it for review.",
          );
        if (
          profile.workspaceId !== workspaceId ||
          !Number.isSafeInteger(profile.revision) ||
          profile.revision < 0
        )
          throw new Error(
            "The current Brand kit could not be loaded. Try again.",
          );
        brandRef = {
          kind: "current",
          expectedKnowledgeRevision: profile.revision,
        };
      }
      const result = await planningFetch<{
        campaign: Campaign;
        brief?: unknown;
      }>(`/api/planning/campaigns/${campaign.id}/${action}`, {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey() },
        body: JSON.stringify({
          expectedVersion: transitionFrom.version,
          ...(brandRef ? { brandRef } : {}),
          ...(action === "approve"
            ? { briefId: transitionFrom.reviewBriefId }
            : {}),
        }),
      });
      if (!current()) return;
      if (action === "archive") router.push("/strategy");
      else {
        setCampaign(result.campaign);
        if (action === "revise") {
          await load();
        }
      }
      notify(
        action === "review"
          ? "Brief submitted for review."
          : action === "approve"
            ? "Brief approved."
            : action === "revise"
              ? "A new draft revision is ready."
              : "Campaign archived.",
      );
    } catch (cause) {
      if (current())
        setError(
          cause instanceof Error
            ? cause.message
            : `Could not ${action} campaign.`,
        );
    } finally {
      transitionPending.current = false;
      if (mountedRef.current) setTransitioning(false);
    }
  };

  if (busy && !campaign)
    return (
      <section className="surface section-space">
        <p>Loading campaign…</p>
      </section>
    );
  if (!campaign)
    return (
      <section className="surface section-space">
        <h2>Campaign unavailable</h2>
        <p role="alert">{error || "The campaign could not be loaded."}</p>
        <Button onClick={() => void load()}>Try again</Button>
      </section>
    );
  const audience = audiencesList.find((item) => item.id === audienceId);
  const selectedAngleById = new Map(angles.map((item) => [item.id, item]));
  const currentAngleScopeKey = angleScopeKey({
    generation,
    workspaceId,
    campaignId,
    audienceId,
    epoch: angleScopeEpochRef.current,
    mutationRevision: angleMutationRevisionRef.current,
  });
  const anglePageLoaded = loadedAngleScopeKey === currentAngleScopeKey;
  const unresolvedAngleStatus = angleLoadError
    ? "Details need retry"
    : anglesLoading
      ? "Loading details"
      : anglePageLoaded
        ? nextAngleCursor === null
          ? "Unavailable"
          : "Not loaded yet"
        : "Loading details";
  const hasUnresolvedStaleAngle =
    anglePageLoaded &&
    nextAngleCursor === null &&
    angleIds.some((id) => !selectedAngleById.has(id));
  const selectedAngleSummary = (
    includeDescriptions: boolean,
    editable = false,
  ) =>
    angleIds.length === 0 ? (
      "Not set"
    ) : (
      <ul className="angle-summary-list">
        {angleIds.map((id, index) => {
          const angle = selectedAngleById.get(id);
          return (
            <li key={id}>
              {angle ? (
                includeDescriptions ? (
                  `${angle.name}: ${angle.description}`
                ) : (
                  angle.name
                )
              ) : (
                <>
                  Selected angle {index + 1}{" "}
                  <span>({unresolvedAngleStatus})</span>
                </>
              )}
              {editable && (
                <Button
                  disabled={pendingAngleId === id}
                  onClick={() =>
                    setAngleIds((current) =>
                      current.filter((selectedId) => selectedId !== id),
                    )
                  }
                >
                  Remove from this draft
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    );
  const canLoadAngleDetails =
    Boolean(audienceId) &&
    (nextAngleCursor !== null || failedAngleRequest !== null);
  const angleDetailsButton = canLoadAngleDetails ? (
    <Button disabled={anglesLoading} onClick={retryAnglePage}>
      {failedAngleRequest ? "Retry angle details" : "Load more angle details"}
    </Button>
  ) : null;
  const angleDetailsError = angleLoadError ? (
    <p role="alert">{angleLoadError}</p>
  ) : null;
  const beginAngleEdit = (angle: PlanningAngle) => {
    const scope = angleListScopeRef.current;
    if (
      !scope ||
      !angle.active ||
      pendingAngleIdRef.current ||
      campaign.state !== "draft"
    )
      return;
    setArchiveAngle(null);
    setEditingAngle({
      id: angle.id,
      expectedVersion: angle.version,
      name: angle.name,
      description: angle.description,
      scope,
      retry: null,
    });
    setAngleMutationError(
      angleVersionConflictIdsRef.current.has(angle.id)
        ? {
            id: angle.id,
            message:
              "This angle had a version conflict. Refresh its version before saving changes.",
            conflict: true,
          }
        : null,
    );
  };
  const cancelAngleEdit = () => {
    if (!editingAngle || pendingAngleIdRef.current === editingAngle.id) return;
    setEditingAngle(null);
    setAngleMutationError(null);
  };
  const advanceAngleMutationRevision = (scope: AngleListScope) => {
    const nextRevision = angleMutationRevisionRef.current + 1;
    angleMutationRevisionRef.current = nextRevision;
    const current = angleListScopeRef.current;
    if (
      current &&
      current.generation === scope.generation &&
      current.workspaceId === scope.workspaceId &&
      current.campaignId === scope.campaignId &&
      current.audienceId === scope.audienceId &&
      current.epoch === scope.epoch &&
      current.mutationRevision === scope.mutationRevision
    )
      angleListScopeRef.current = {
        ...current,
        mutationRevision: nextRevision,
      };
    invalidateAngleRequests();
  };
  const saveAngleEdit = async () => {
    if (researchLockRef.current) return;
    if (
      !editingAngle ||
      pendingAngleIdRef.current ||
      angleVersionConflictIdsRef.current.has(editingAngle.id) ||
      campaign.state !== "draft" ||
      !isAngleScopeCurrent(editingAngle.scope)
    )
      return;
    const edit = editingAngle;
    const payload = JSON.stringify({
      expectedVersion: edit.expectedVersion,
      name: edit.name,
      description: edit.description,
    });
    const key =
      edit.retry?.payload === payload ? edit.retry.key : idempotencyKey();
    setEditingAngle({ ...edit, retry: { payload, key } });
    pendingAngleIdRef.current = edit.id;
    setPendingAngleId(edit.id);
    setAngleMutationError(null);
    invalidateAngleRequests();
    try {
      const saved = await planningFetch<PlanningAngle>(
        `/api/planning/angles/${encodeURIComponent(edit.id)}`,
        {
          method: "PATCH",
          headers: { "Idempotency-Key": key },
          body: payload,
        },
      );
      if (!isAngleScopeCurrent(edit.scope)) return;
      if (!saved.active || saved.id !== edit.id)
        throw new Error("The updated angle could not be reconciled.");
      knownAngleVersionsRef.current.set(saved.id, saved);
      const updatedRows = anglesRef.current.map((angle) =>
        angle.id === saved.id ? saved : angle,
      );
      angleVersionConflictIdsRef.current.delete(edit.id);
      anglesRef.current = updatedRows;
      setAngles(updatedRows);
      pendingAngleIdRef.current = null;
      setPendingAngleId(null);
      advanceAngleMutationRevision(edit.scope);
      setEditingAngle(null);
      setAngleMutationError(null);
      notify("Reusable angle updated.");
      void loadAnglePage(null, "refresh", true);
    } catch (cause) {
      if (!isAngleScopeCurrent(edit.scope)) return;
      const conflict =
        typeof cause === "object" &&
        cause !== null &&
        "status" in cause &&
        (cause as { status?: unknown }).status === 409;
      setAngleMutationError({
        id: edit.id,
        message:
          cause instanceof Error ? cause.message : "Angle could not be saved.",
        conflict,
      });
      if (conflict) angleVersionConflictIdsRef.current.add(edit.id);
    } finally {
      if (isAngleScopeCurrent(edit.scope)) {
        pendingAngleIdRef.current = null;
        setPendingAngleId(null);
      }
    }
  };
  const reconcileAngleEdit = async () => {
    if (
      !editingAngle ||
      !angleMutationError?.conflict ||
      pendingAngleIdRef.current ||
      !isAngleScopeCurrent(editingAngle.scope)
    )
      return;
    const edit = editingAngle;
    pendingAngleIdRef.current = edit.id;
    setPendingAngleId(edit.id);
    try {
      const pageCursor = anglePageCursorByIdRef.current.get(edit.id) ?? null;
      const latestPage = await loadAnglePage(pageCursor, "refresh", true);
      if (!isAngleScopeCurrent(edit.scope)) return;
      if (latestPage === null) {
        setAngleMutationError({
          id: edit.id,
          message:
            "The latest angle version could not load. Retry the refresh before saving.",
          conflict: true,
        });
        return;
      }
      const latest = latestPage?.find((angle) => angle.id === edit.id);
      if (!latest?.active) {
        setAngleMutationError({
          id: edit.id,
          message:
            "This refreshed page does not contain the angle. That does not confirm it was archived. Your typed changes are preserved; load more angles or retry this page, then refresh the version again.",
          conflict: true,
        });
        return;
      }
      setEditingAngle({
        ...edit,
        expectedVersion: latest.version,
        retry: null,
      });
      angleVersionConflictIdsRef.current.delete(edit.id);
      setAngleMutationError({
        id: edit.id,
        message:
          "The latest saved version is loaded. Your typed changes are still here; save to apply them to that version.",
        conflict: false,
      });
    } finally {
      if (isAngleScopeCurrent(edit.scope)) {
        pendingAngleIdRef.current = null;
        setPendingAngleId(null);
      }
    }
  };
  const beginAngleArchive = (angle: PlanningAngle) => {
    const scope = angleListScopeRef.current;
    if (
      !scope ||
      !angle.active ||
      pendingAngleIdRef.current ||
      campaign.state !== "draft"
    )
      return;
    setEditingAngle(null);
    setArchiveAngle({
      id: angle.id,
      name: angle.name,
      expectedVersion: angle.version,
      scope,
      retryKey: idempotencyKey(),
    });
    setAngleMutationError(
      angleVersionConflictIdsRef.current.has(angle.id)
        ? {
            id: angle.id,
            message:
              "This angle had a version conflict. Refresh its version before confirming an archive.",
            conflict: true,
          }
        : null,
    );
  };
  const reconcileAngleArchive = async () => {
    if (
      !archiveAngle ||
      angleMutationError?.id !== archiveAngle.id ||
      !angleMutationError.conflict ||
      pendingAngleIdRef.current ||
      !isAngleScopeCurrent(archiveAngle.scope)
    )
      return;
    const archive = archiveAngle;
    pendingAngleIdRef.current = archive.id;
    setPendingAngleId(archive.id);
    try {
      const pageCursor = anglePageCursorByIdRef.current.get(archive.id) ?? null;
      const latestPage = await loadAnglePage(pageCursor, "refresh", true);
      if (!isAngleScopeCurrent(archive.scope)) return;
      if (latestPage === null) {
        setAngleMutationError({
          id: archive.id,
          message:
            "The latest angle version could not load. Retry the refresh before confirming the archive.",
          conflict: true,
        });
        return;
      }
      const latest = latestPage.find((angle) => angle.id === archive.id);
      if (!latest?.active) {
        setAngleMutationError({
          id: archive.id,
          message:
            "This refreshed page does not contain the angle. That does not confirm it was archived. Load more angles or retry this page; the old version cannot be archived again.",
          conflict: true,
        });
        return;
      }
      angleVersionConflictIdsRef.current.delete(archive.id);
      setArchiveAngle({
        ...archive,
        expectedVersion: latest.version,
        retryKey: idempotencyKey(),
      });
      setAngleMutationError({
        id: archive.id,
        message:
          "The latest active version is loaded. Confirm archive to submit a new command with that version.",
        conflict: false,
      });
    } finally {
      if (isAngleScopeCurrent(archive.scope)) {
        pendingAngleIdRef.current = null;
        setPendingAngleId(null);
      }
    }
  };
  const confirmAngleArchive = async () => {
    if (researchLockRef.current) return;
    if (
      !archiveAngle ||
      (angleMutationError?.id === archiveAngle.id &&
        angleMutationError.conflict) ||
      pendingAngleIdRef.current ||
      campaign.state !== "draft" ||
      !isAngleScopeCurrent(archiveAngle.scope)
    )
      return;
    const archive = archiveAngle;
    const payload = JSON.stringify({
      expectedVersion: archive.expectedVersion,
    });
    pendingAngleIdRef.current = archive.id;
    setPendingAngleId(archive.id);
    setAngleMutationError(null);
    invalidateAngleRequests();
    try {
      const result = await planningFetch<PlanningAngle>(
        `/api/planning/angles/${encodeURIComponent(archive.id)}/archive`,
        {
          method: "POST",
          headers: { "Idempotency-Key": archive.retryKey },
          body: payload,
        },
      );
      if (!isAngleScopeCurrent(archive.scope)) return;
      if (result.id !== archive.id || result.active)
        throw new Error("The archived angle could not be reconciled.");
      angleVersionConflictIdsRef.current.delete(archive.id);
      knownAngleVersionsRef.current.set(result.id, result);
      const remainingRows = anglesRef.current.filter(
        (angle) => angle.id !== archive.id,
      );
      anglePageCursorByIdRef.current.delete(archive.id);
      anglesRef.current = remainingRows;
      setAngles(remainingRows);
      setAngleIds((current) => current.filter((id) => id !== archive.id));
      pendingAngleIdRef.current = null;
      setPendingAngleId(null);
      advanceAngleMutationRevision(archive.scope);
      setArchiveAngle(null);
      setAngleMutationError(null);
      notify(
        angleIds.includes(archive.id)
          ? "Reusable angle archived and removed from this draft. Save the campaign draft to persist that selection change."
          : "Reusable angle archived. Existing campaign selections still require an explicit draft save.",
      );
      void loadAnglePage(null, "refresh", true);
    } catch (cause) {
      if (!isAngleScopeCurrent(archive.scope)) return;
      setAngleMutationError({
        id: archive.id,
        message:
          cause instanceof Error
            ? cause.message
            : "Angle could not be archived.",
        conflict:
          typeof cause === "object" &&
          cause !== null &&
          "status" in cause &&
          (cause as { status?: unknown }).status === 409,
      });
      if (
        typeof cause === "object" &&
        cause !== null &&
        "status" in cause &&
        (cause as { status?: unknown }).status === 409
      )
        angleVersionConflictIdsRef.current.add(archive.id);
    } finally {
      if (isAngleScopeCurrent(archive.scope)) {
        pendingAngleIdRef.current = null;
        setPendingAngleId(null);
      }
    }
  };
  return (
    <>
      <PageHeader
        title={
          campaign.state === "draft"
            ? "Plan a campaign"
            : `Campaign · ${campaign.state}`
        }
      />
      <p className="muted">
        <Link href="/strategy">Strategy</Link> ›{" "}
        {campaign.state === "draft"
          ? (audience?.label ?? "Choose an audience")
          : brief?.id === campaign.reviewBriefId &&
              brief.campaignId === campaign.id
            ? brief.snapshot.audience.label
            : campaign.state === "archived" && !campaign.reviewBriefId
              ? "Archived draft history"
              : "Brief revision"}
      </p>
      {error && (
        <div className="inline-notice" role="alert">
          {error}
        </div>
      )}
      {restored && hasChoices && (
        <p role="status">
          Your unsaved choices are shown below. The saved draft uses{" "}
          {campaign.format ?? "no format"}, {campaign.pace ?? "no pace"},
          captions{" "}
          {campaign.spokenCaptions === null
            ? "unset"
            : campaign.spokenCaptions
              ? "on"
              : "off"}
          . Review before saving.
        </p>
      )}
      <CampaignResearchPanel
        recoverChoices={hasChoices}
        campaign={campaign}
        dirty={researchDirty}
        blocked={busy || transitioning || pendingAngleId !== null}
        onLockChange={setResearchLock}
        onReadinessChange={setReadiness}
        onDetached={(version) => {
          setError("");
          setCampaign((current) =>
            current?.id === campaign.id
              ? { ...current, version: Math.max(current.version, version) }
              : current,
          );
        }}
        onReload={(current, keepChoices) => {
          setError("");
          setAngleName("");
          setAngleDescription("");
          setEditingAngle(null);
          setArchiveAngle(null);
          setAngleMutationError(null);
          applyCampaign(current, "", !keepChoices);
        }}
      />
      {campaign.state !== "draft" ? (
        <section
          className="surface planner-step"
          inert={researchLocked}
          aria-busy={researchLocked}
        >
          <h2>
            {campaign.state === "review"
              ? "Brief submitted for review"
              : campaign.state === "approved"
                ? "Brief approved"
                : "Campaign archived"}
          </h2>
          {campaign.reviewBriefId ? (
            brief?.id === campaign.reviewBriefId &&
            brief.campaignId === campaign.id ? (
              <>
                <p>
                  Immutable brief revision {brief.revision} from campaign
                  version {brief.sourceCampaignVersion} (snapshot schema
                  {brief.schemaVersion}). Approval preserves this content; it
                  does not schedule or publish anything.
                </p>
                <dl>
                  <dt>Goal</dt>
                  <dd>
                    {brief.snapshot.objective.text}{" "}
                    <small>
                      Goal version {brief.snapshot.objective.version}
                    </small>
                  </dd>
                  <dt>Audience</dt>
                  <dd>
                    {brief.snapshot.audience.label}{" "}
                    <small>
                      Audience {brief.snapshot.audience.id}, version{" "}
                      {brief.snapshot.audience.version}
                    </small>
                  </dd>
                  <dt>Angles</dt>
                  <dd>
                    <ol className="angle-summary-list">
                      {brief.snapshot.angles.map((angle) => (
                        <li key={angle.id}>
                          <strong>{angle.name}</strong>
                          <p>{angle.description}</p>
                          <small>
                            Source: {angle.provenance}; ID: {angle.id}
                          </small>
                        </li>
                      ))}
                    </ol>
                  </dd>
                  <dt>Where</dt>
                  <dd>{brief.snapshot.channel}</dd>
                  <dt>Accounts</dt>
                  <dd>
                    {brief.snapshot.accounts
                      .map(
                        (account) =>
                          `${account.kind}: ${account.id} (version ${account.sourceVersion})`,
                      )
                      .join(", ") || "Not set"}
                  </dd>
                  <dt>Format</dt>
                  <dd>{brief.snapshot.format}</dd>
                  <dt>Pace</dt>
                  <dd>{brief.snapshot.pace}</dd>
                  <dt>Spoken captions</dt>
                  <dd>{brief.snapshot.spokenCaptions ? "On" : "Off"}</dd>
                </dl>
              </>
            ) : briefLoading ? (
              <p role="status">Loading immutable brief revision…</p>
            ) : (
              <>
                <p role="alert">
                  {briefLoadError || "The saved brief snapshot is unavailable."}
                </p>
                <Button
                  disabled={briefLoading}
                  onClick={() => void fetchBriefSnapshot(campaign)}
                >
                  Retry brief snapshot
                </Button>
              </>
            )
          ) : campaign.state === "archived" ? (
            <p>
              This draft was archived before a brief revision was saved. Its
              incomplete draft history remains available, but no immutable brief
              snapshot exists.
            </p>
          ) : (
            <p role="alert">
              This campaign does not reference a saved brief revision, so its
              reviewed content cannot be displayed.
            </p>
          )}
          {campaign.state === "review" &&
            brief &&
            brief.id === campaign.reviewBriefId &&
            brief.sourceCampaignVersion + 1 !== campaign.version && (
              <p role="alert">
                The campaign changed after this brief was prepared. Revise the
                draft and submit it for review again.
              </p>
            )}
          <div className="inline">
            {campaign.state === "review" && (
              <Button
                disabled={!readyForApproval}
                onClick={() => void mutateTransition("approve")}
              >
                Approve brief
              </Button>
            )}
            {(campaign.state === "review" || campaign.state === "approved") && (
              <Button onClick={() => void mutateTransition("revise")}>
                Revise
              </Button>
            )}
            {campaign.state !== "archived" && (
              <Button onClick={() => void mutateTransition("archive")}>
                Archive
              </Button>
            )}
          </div>
        </section>
      ) : (
        <div
          className="planner-layout"
          inert={researchLocked || busy || transitioning}
          aria-busy={researchLocked || busy || transitioning}
        >
          <section
            className="surface planner-step"
            inert={researchLocked}
            aria-busy={researchLocked}
          >
            <h2 className="label">
              {labels[step - 1]} · {step} of 5
            </h2>
            {changedWithPaid && (
              <div className="inline-notice" role="alert">
                Remove the saved paid accounts before changing this selection.
                Planning cannot verify paid accounts yet.
                <Button onClick={accounts.removePaid}>
                  Remove saved paid accounts
                </Button>
              </div>
            )}
            {step === 1 && (
              <>
                <h2>Choose an audience and five distinct angles</h2>
                <label>
                  Audience
                  <select
                    value={audienceId}
                    onChange={(event) => {
                      const nextAudienceId = event.target.value;
                      invalidateAngleRequests();
                      angleListScopeRef.current = {
                        generation,
                        workspaceId,
                        campaignId,
                        audienceId: nextAudienceId,
                        epoch: ++angleScopeEpochRef.current,
                        mutationRevision: angleMutationRevisionRef.current,
                      };
                      angleVersionConflictIdsRef.current.clear();
                      anglesRef.current = [];
                      anglePageCursorByIdRef.current.clear();
                      setAngles([]);
                      setNextAngleCursor(null);
                      setLoadedAngleScopeKey(null);
                      setAngleLoadError("");
                      setAudienceId(nextAudienceId);
                      setAngleIds([]);
                    }}
                  >
                    <option value="">Choose an audience</option>
                    {audiencesList
                      .filter((item) => item.active)
                      .map((item) => (
                        <option value={item.id} key={item.id}>
                          {item.label}
                        </option>
                      ))}
                  </select>
                </label>
                <p>
                  Selected {angleIds.length} of at least 5. Angle descriptions
                  are saved with this audience.
                </p>
                {angleIds.length > 0 && (
                  <section aria-label="Selected angles in this draft">
                    <h3>Selected angles in this draft</h3>
                    <ul className="angle-summary-list">
                      {angleIds.map((id, index) => {
                        const angle = selectedAngleById.get(id);
                        return (
                          <li key={id}>
                            {angle ? (
                              <strong>{angle.name}</strong>
                            ) : (
                              <>
                                Selected angle {index + 1} (
                                {unresolvedAngleStatus})
                              </>
                            )}
                            <Button
                              disabled={pendingAngleId === id}
                              onClick={() =>
                                setAngleIds((current) =>
                                  current.filter(
                                    (selectedId) => selectedId !== id,
                                  ),
                                )
                              }
                            >
                              Remove from this draft
                            </Button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                )}
                {angles.map((angle) => (
                  <div className="info-row" key={angle.id}>
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        disabled={!angle.active || pendingAngleId === angle.id}
                        checked={angleIds.includes(angle.id)}
                        onChange={(event) =>
                          setAngleIds((current) =>
                            event.target.checked
                              ? current.includes(angle.id)
                                ? current
                                : [...current, angle.id]
                              : current.filter((id) => id !== angle.id),
                          )
                        }
                      />
                      <span>
                        <strong>{angle.name}</strong>
                        <small>{angle.description}</small>
                      </span>
                    </label>
                    {angle.active && (
                      <div className="inline">
                        <Button
                          disabled={
                            pendingAngleId !== null ||
                            editingAngle !== null ||
                            archiveAngle !== null
                          }
                          onClick={() => beginAngleEdit(angle)}
                        >
                          Edit angle
                        </Button>
                        <Button
                          disabled={
                            pendingAngleId !== null ||
                            editingAngle !== null ||
                            archiveAngle !== null
                          }
                          onClick={() => beginAngleArchive(angle)}
                        >
                          Archive angle
                        </Button>
                      </div>
                    )}
                    {editingAngle?.id === angle.id && (
                      <form
                        aria-label={`Edit angle ${angle.name}`}
                        onSubmit={(event) => {
                          event.preventDefault();
                          void saveAngleEdit();
                        }}
                      >
                        <label htmlFor={`angle-name-${angle.id}`}>
                          Angle name
                        </label>
                        <input
                          id={`angle-name-${angle.id}`}
                          required
                          maxLength={120}
                          value={editingAngle.name}
                          disabled={pendingAngleId === angle.id}
                          onChange={(event) =>
                            setEditingAngle((current) =>
                              current?.id === angle.id
                                ? { ...current, name: event.target.value }
                                : current,
                            )
                          }
                        />
                        <label htmlFor={`angle-description-${angle.id}`}>
                          What it says
                        </label>
                        <textarea
                          id={`angle-description-${angle.id}`}
                          rows={3}
                          maxLength={2000}
                          value={editingAngle.description}
                          disabled={pendingAngleId === angle.id}
                          onChange={(event) =>
                            setEditingAngle((current) =>
                              current?.id === angle.id
                                ? {
                                    ...current,
                                    description: event.target.value,
                                  }
                                : current,
                            )
                          }
                        />
                        {angleMutationError?.id === angle.id && (
                          <div role="alert">
                            <p>{angleMutationError.message}</p>
                            {angleMutationError.conflict && (
                              <Button
                                disabled={pendingAngleId === angle.id}
                                onClick={() => void reconcileAngleEdit()}
                              >
                                Refresh angle version
                              </Button>
                            )}
                          </div>
                        )}
                        <div className="inline">
                          <Button
                            type="submit"
                            disabled={
                              pendingAngleId === angle.id ||
                              (angleMutationError?.id === angle.id &&
                                angleMutationError.conflict)
                            }
                          >
                            {pendingAngleId === angle.id
                              ? "Saving angle…"
                              : "Save angle"}
                          </Button>
                          <Button
                            disabled={pendingAngleId === angle.id}
                            onClick={cancelAngleEdit}
                          >
                            Cancel edit
                          </Button>
                        </div>
                      </form>
                    )}
                    {archiveAngle?.id === angle.id && (
                      <fieldset>
                        <legend>Archive reusable angle?</legend>
                        <p>
                          This removes the angle from active reusable choices
                          and preserves saved brief history. If it is selected
                          here, it will be removed from this draft locally; save
                          the campaign draft to persist that selection change.
                        </p>
                        {angleMutationError?.id === angle.id && (
                          <div role="alert">
                            <p>{angleMutationError.message}</p>
                            {angleMutationError.conflict && (
                              <Button
                                disabled={pendingAngleId === angle.id}
                                onClick={() => void reconcileAngleArchive()}
                              >
                                Refresh angle version
                              </Button>
                            )}
                          </div>
                        )}
                        <div className="inline">
                          <Button
                            disabled={
                              pendingAngleId === angle.id ||
                              (angleMutationError?.id === angle.id &&
                                angleMutationError.conflict)
                            }
                            onClick={() => void confirmAngleArchive()}
                          >
                            {pendingAngleId === angle.id
                              ? "Archiving angle…"
                              : "Confirm archive"}
                          </Button>
                          <Button
                            disabled={pendingAngleId === angle.id}
                            onClick={() => {
                              setArchiveAngle(null);
                              setAngleMutationError(null);
                            }}
                          >
                            Cancel archive
                          </Button>
                        </div>
                      </fieldset>
                    )}
                  </div>
                ))}
                {angleMutationError &&
                  !angles.some(
                    (angle) => angle.id === angleMutationError.id,
                  ) && <p role="alert">{angleMutationError.message}</p>}
                {anglesLoading && (
                  <p role="status">
                    {nextAngleCursor
                      ? "Loading more angles…"
                      : "Loading angles…"}
                  </p>
                )}
                {angleLoadError && <p role="alert">{angleLoadError}</p>}
                {nextAngleCursor !== null && (
                  <Button
                    disabled={anglesLoading || pendingAngleId !== null}
                    onClick={retryAnglePage}
                  >
                    {failedAngleRequest?.mode === "refresh"
                      ? "Retry angle refresh"
                      : failedAngleRequest?.mode === "replace"
                        ? "Retry angle loading"
                        : "Load more angles"}
                  </Button>
                )}
                {angleLoadError && nextAngleCursor === null && (
                  <Button
                    disabled={anglesLoading || pendingAngleId !== null}
                    onClick={retryAnglePage}
                  >
                    Retry angle loading
                  </Button>
                )}
                <form
                  onSubmit={async (event) => {
                    event.preventDefault();
                    if (
                      !audienceId ||
                      researchLockRef.current ||
                      pendingAngleIdRef.current
                    )
                      return;
                    const requestScope = angleListScopeRef.current;
                    if (!requestScope || requestScope.audienceId !== audienceId)
                      return;
                    const key = idempotencyKey();
                    const creating = `create:${key}`;
                    pendingAngleIdRef.current = creating;
                    setPendingAngleId(creating);
                    try {
                      const angle = await planningFetch<{ id: string }>(
                        "/api/planning/angles",
                        {
                          method: "POST",
                          headers: { "Idempotency-Key": key },
                          body: JSON.stringify({
                            audienceId,
                            name: angleName,
                            description: angleDescription,
                          }),
                        },
                      );
                      if (!isAngleScopeCurrent(requestScope)) return;
                      setAngleIds((current) =>
                        current.includes(angle.id)
                          ? current
                          : [...current, angle.id],
                      );
                      setAngleName("");
                      setAngleDescription("");
                      await loadAnglePage(null, "refresh");
                    } catch (cause) {
                      if (!isAngleScopeCurrent(requestScope)) return;
                      setError(
                        cause instanceof Error
                          ? cause.message
                          : "Angle could not be saved.",
                      );
                    } finally {
                      if (pendingAngleIdRef.current === creating) {
                        pendingAngleIdRef.current = null;
                        setPendingAngleId(null);
                      }
                    }
                  }}
                >
                  <label>
                    Angle name
                    <input
                      required
                      value={angleName}
                      disabled={pendingAngleId?.startsWith("create:")}
                      maxLength={120}
                      onChange={(event) => setAngleName(event.target.value)}
                    />
                  </label>
                  <label>
                    What it says
                    <textarea
                      rows={2}
                      value={angleDescription}
                      disabled={pendingAngleId?.startsWith("create:")}
                      maxLength={2000}
                      onChange={(event) =>
                        setAngleDescription(event.target.value)
                      }
                    />
                  </label>
                  <Button
                    type="submit"
                    disabled={!audienceId || pendingAngleId !== null}
                  >
                    Add angle
                  </Button>
                </form>
                {(angleIds.length < 5 || hasUnresolvedStaleAngle) && (
                  <div>
                    <p>
                      Save this incomplete draft at Angles after removing any
                      selected angles you no longer want to keep.
                    </p>
                    <Button
                      disabled={busy || pendingAngleId !== null}
                      onClick={() => void save(1)}
                    >
                      Save incomplete draft at Angles
                    </Button>
                  </div>
                )}
                <AngleSuggestions
                  campaignId={campaignId}
                  audienceId={audienceId}
                  disabled={
                    busy ||
                    transitioning ||
                    researchLocked ||
                    pendingAngleId !== null ||
                    !!editingAngle ||
                    !!archiveAngle
                  }
                  onAccepted={(accepted) => {
                    const scope = angleListScopeRef.current;
                    if (
                      !scope ||
                      !isAngleScopeCurrent(scope) ||
                      pendingAngleIdRef.current ||
                      researchLockRef.current
                    )
                      return;
                    // Acceptance adds verified rows while any outstanding list
                    // read retains ownership of its page, cursor and completion.
                    const byId = new Map(
                      anglesRef.current.map((angle) => [angle.id, angle]),
                    );
                    for (const angle of accepted) {
                      const known = knownAngleVersionsRef.current.get(angle.id);
                      const current =
                        known && known.version >= angle.version ? known : angle;
                      knownAngleVersionsRef.current.set(angle.id, current);
                      const previous = byId.get(angle.id);
                      if (!previous || previous.version < current.version)
                        byId.set(angle.id, current);
                    }
                    const merged = [...byId.values()];
                    anglesRef.current = merged;
                    setAngles(merged);
                  }}
                />
              </>
            )}
            {step === 2 && (
              <>
                <h2>Where should this campaign run?</h2>
                <Pills
                  items={["organic", "paid", "both"]}
                  value={channel}
                  onChange={accounts.changeChannel}
                />
                <p>
                  Switching channels removes accounts outside your new
                  selection.
                </p>
                {accounts.notices}
              </>
            )}
            {step === 3 && (
              <>
                <h2>Choose real connected accounts</h2>
                {accounts.choices}
                <Button href="/settings/integrations">
                  Connect an account
                </Button>
              </>
            )}
            {step === 4 && (
              <>
                <h2>Choose format and pace</h2>
                <p className="control-label">Format</p>
                <Pills
                  items={["mix", "video", "slideshow"]}
                  value={format}
                  onChange={setFormat}
                />
                <p className="control-label">Posting pace</p>
                <Pills
                  items={["daily", "twice_daily", "three_weekly"]}
                  value={pace}
                  onChange={setPace}
                />
                <div className="info-row">
                  Spoken captions
                  <Toggle
                    label="Spoken captions"
                    value={captions ?? false}
                    onChange={setCaptions}
                  />
                </div>
              </>
            )}
            {step === 5 && (
              <>
                <h2>Review your draft</h2>
                <dl>
                  <dt>Goal</dt>
                  <dd>{objective || "Not set"}</dd>
                  <dt>Audience</dt>
                  <dd>{audience?.label || "Not set"}</dd>
                  <dt>Angles</dt>
                  <dd>{selectedAngleSummary(true, true)}</dd>
                  <dt>Where</dt>
                  <dd>{channel || "Not set"}</dd>
                  <dt>Accounts</dt>
                  <dd>{accounts.summary}</dd>
                  <dt>Format</dt>
                  <dd>{format || "Not set"}</dd>
                  <dt>Pace</dt>
                  <dd>{pace || "Not set"}</dd>
                  <dt>Spoken captions</dt>
                  <dd>
                    {captions === null ? "Not set" : captions ? "On" : "Off"}
                  </dd>
                </dl>
                {accounts.notices}
                {accounts.needsReview && (
                  <p>
                    Review your account choices in step 3 before submitting.
                  </p>
                )}
                {angleDetailsError}
                {angleDetailsButton}
                <p>
                  A draft is not approved, scheduled, published, or an ad
                  activation.
                </p>
                <div className="inline">
                  <Button
                    disabled={busy || transitioning}
                    onClick={() => void save(5)}
                  >
                    Save draft
                  </Button>
                  <Button
                    className="dark"
                    disabled={!readyForReview}
                    onClick={() => void mutateTransition("review")}
                  >
                    Submit brief for review
                  </Button>
                </div>
              </>
            )}
            <div className="modal-actions">
              <Button
                disabled={
                  step === 1 ||
                  busy ||
                  changedWithPaid ||
                  pendingAngleId !== null
                }
                onClick={() => void save(step - 1)}
              >
                Back
              </Button>
              {step < 5 && (
                <Button
                  className="dark"
                  disabled={
                    busy ||
                    changedWithPaid ||
                    pendingAngleId !== null ||
                    (step === 1 && angleIds.length < 5)
                  }
                  onClick={() => void save(step + 1)}
                >
                  Save and continue
                </Button>
              )}
            </div>
          </section>
          <aside className="planner-progress">
            {labels.map((label, index) => (
              <button
                type="button"
                className={step === index + 1 ? "active" : ""}
                key={label}
                disabled={busy || changedWithPaid || pendingAngleId !== null}
                onClick={() => void save(index + 1)}
              >
                <span>{index + 1}</span>
                {label}
              </button>
            ))}
          </aside>
        </div>
      )}
    </>
  );
}
