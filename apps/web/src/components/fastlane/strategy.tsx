"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  idempotencyKey,
  usePlanningFetch,
  usePlanningWorkspace,
} from "@/modules/planning/client/api";
import {
  Button,
  DotText,
  Empty,
  Icon,
  Modal,
  Notice,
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
  accountRefs?: Array<{
    kind: "organic" | "paid";
    id: string;
    sourceVersion?: string;
  }>;
};

export function Strategy({
  path,
  notify,
}: {
  path: string;
  notify: (s: string) => void;
}) {
  const planningFetch = usePlanningFetch();
  const { generation } = usePlanningWorkspace();
  const generationRef = useRef(generation);
  const router = useRouter();
  const [goal, setGoal] = useState("");
  const [goalVersion, setGoalVersion] = useState<number | null>(null);
  const [draftGoal, setDraftGoal] = useState("");
  const [modal, setModal] = useState("");
  const [audiencesList, setAudiencesList] = useState<Audience[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [audienceLoadError, setAudienceLoadError] = useState("");
  const [campaignLoadError, setCampaignLoadError] = useState("");
  const [goalLoadError, setGoalLoadError] = useState("");
  const [newAudience, setNewAudience] = useState("");
  const load = useCallback(async () => {
    setLoading(true);
    setAudienceLoadError("");
    setCampaignLoadError("");
    setGoalLoadError("");
    const [objective, audiencePage, campaignPage] = await Promise.allSettled([
      planningFetch<{ text: string; version: number } | null>(
        "/api/planning/objective",
      ),
      planningFetch<{ items: Audience[] }>("/api/planning/audiences"),
      planningFetch<{ items: Campaign[] }>("/api/planning/campaigns"),
    ]);
    if (objective.status === "fulfilled") {
      setGoal(objective.value?.text ?? "");
      setGoalVersion(objective.value?.version ?? null);
    } else setGoalLoadError("Workspace goal could not load.");
    if (audiencePage.status === "fulfilled")
      setAudiencesList(audiencePage.value.items);
    else setAudienceLoadError("Audiences are unavailable right now.");
    if (campaignPage.status === "fulfilled")
      setCampaigns(campaignPage.value.items);
    else setCampaignLoadError("Campaign drafts could not load.");
    setLoading(false);
  }, [planningFetch]);
  useEffect(() => {
    if (generationRef.current === generation) return;
    generationRef.current = generation;
    setGoal("");
    setGoalVersion(null);
    setAudiencesList([]);
    setCampaigns([]);
    setAudienceLoadError("");
    setCampaignLoadError("");
    setGoalLoadError("");
  }, [generation]);
  useEffect(() => {
    if (path === "/strategy" || path === "/strategy/new") void load();
  }, [path, load]);

  const startCampaign = async (audienceId?: string) => {
    try {
      const campaign = await planningFetch<Campaign>(
        "/api/planning/campaigns",
        {
          method: "POST",
          headers: { "Idempotency-Key": idempotencyKey() },
          body: JSON.stringify({ ...(audienceId ? { audienceId } : {}) }),
        },
      );
      router.push(`/strategy/campaign/${campaign.id}`);
    } catch (cause) {
      notify(
        cause instanceof Error ? cause.message : "Campaign could not start.",
      );
    }
  };

  if (path.startsWith("/strategy/campaign/"))
    return (
      <Planner
        key={`${path}:${generation}`}
        campaignId={path.split("/")[3] ?? ""}
        notify={notify}
      />
    );
  if (path.endsWith("/plan"))
    return (
      <AudienceCampaignStart
        audienceId={path.split("/")[2] ?? ""}
        start={startCampaign}
      />
    );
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
                  <Button onClick={() => void startCampaign(audience.id)}>
                    Plan for this audience
                  </Button>
                </div>
              ))
          )}
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              try {
                const audience = await planningFetch<Audience>(
                  "/api/planning/audiences",
                  {
                    method: "POST",
                    headers: { "Idempotency-Key": idempotencyKey() },
                    body: JSON.stringify({ label: newAudience }),
                  },
                );
                setAudiencesList([...audiencesList, audience]);
                setNewAudience("");
              } catch (cause) {
                notify(
                  cause instanceof Error
                    ? cause.message
                    : "Audience could not be added.",
                );
              }
            }}
          >
            <label>
              New audience
              <input
                value={newAudience}
                onChange={(event) => setNewAudience(event.target.value)}
                required
                maxLength={120}
              />
            </label>
            <Button type="submit">Add audience</Button>
          </form>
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
              onClick={() => {
                setDraftGoal(goal);
                setModal("goal");
              }}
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
          {goalLoadError && <p role="status">{goalLoadError}</p>}
        </section>
      )}
      {modal === "goal" && (
        <Modal title="Your goal" drawer onClose={() => setModal("")}>
          <p>What should Relay work towards for your business?</p>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void planningFetch<{ text: string; version: number }>(
                "/api/planning/objective",
                {
                  method: "PATCH",
                  headers: { "Idempotency-Key": idempotencyKey() },
                  body: JSON.stringify({
                    text: draftGoal,
                    expectedVersion: goalVersion,
                  }),
                },
              ).then(
                (saved) => {
                  setGoal(saved.text);
                  setGoalVersion(saved.version);
                  setModal("");
                  notify("Goal saved.");
                },
                (cause: unknown) =>
                  notify(
                    cause instanceof Error
                      ? cause.message
                      : "Goal could not be saved.",
                  ),
              );
            }}
          >
            <label>
              Goal
              <textarea
                rows={3}
                value={draftGoal}
                maxLength={2000}
                required
                onChange={(event) => setDraftGoal(event.target.value)}
              />
            </label>
            <Button type="submit" className="dark">
              Save goal
            </Button>
          </form>
        </Modal>
      )}
      {modal === "audiences" && (
        <Modal title="Your audiences" drawer onClose={() => setModal("")}>
          <p>
            Audiences are managed by Intelligence and linked to campaign drafts
            by stable ID.
          </p>
          {audiencesList.map((audience) => (
            <div className="info-row" key={audience.id}>
              <strong>{audience.label}</strong>
              {audience.active && (
                <Button
                  onClick={async () => {
                    try {
                      await planningFetch(
                        `/api/planning/audiences/${audience.id}/archive`,
                        {
                          method: "POST",
                          headers: { "Idempotency-Key": idempotencyKey() },
                          body: JSON.stringify({
                            expectedVersion: audience.version,
                          }),
                        },
                      );
                      setAudiencesList(
                        audiencesList.map((item) =>
                          item.id === audience.id
                            ? { ...item, active: false }
                            : item,
                        ),
                      );
                    } catch (cause) {
                      notify(
                        cause instanceof Error
                          ? cause.message
                          : "Audience could not be archived.",
                      );
                    }
                  }}
                >
                  Archive
                </Button>
              )}
            </div>
          ))}
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              try {
                const audience = await planningFetch<Audience>(
                  "/api/planning/audiences",
                  {
                    method: "POST",
                    headers: { "Idempotency-Key": idempotencyKey() },
                    body: JSON.stringify({ label: newAudience }),
                  },
                );
                setAudiencesList([...audiencesList, audience]);
                setNewAudience("");
              } catch (cause) {
                notify(
                  cause instanceof Error
                    ? cause.message
                    : "Audience could not be added.",
                );
              }
            }}
          >
            <label>
              New audience
              <input
                value={newAudience}
                onChange={(event) => setNewAudience(event.target.value)}
                required
                maxLength={120}
              />
            </label>
            <Button type="submit">Add audience</Button>
          </form>
        </Modal>
      )}
    </>
  );
}

function AudienceCampaignStart({
  audienceId,
  start,
}: {
  audienceId: string;
  start: (id?: string) => Promise<void>;
}) {
  return (
    <section className="surface section-space">
      <h2>Start a campaign</h2>
      <p>Start with this audience and save a draft as you plan.</p>
      <Button className="dark" onClick={() => void start(audienceId)}>
        Open planner
      </Button>
    </section>
  );
}

function Calendar() {
  const [date, setDate] = useState(new Date(2026, 9, 1));
  const [day, setDay] = useState(0);
  const [key, setKey] = useState(false);
  const month = date.toLocaleDateString("en-AU", {
    month: "long",
    year: "numeric",
  });
  const start =
    (new Date(date.getFullYear(), date.getMonth(), 1).getDay() + 6) % 7;
  const total = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  const change = (n: number) =>
    setDate(new Date(date.getFullYear(), date.getMonth() + n, 1));
  return (
    <>
      <div className="calendar-toolbar">
        <h2>{month}</h2>
        <div className="inline">
          <Button onClick={() => setKey(!key)}>
            ◌ ● <span className="orange">■</span> Key
          </Button>
          <Button onClick={() => change(-1)} title="Previous month">
            ‹
          </Button>
          <Button onClick={() => setDate(new Date(2026, 9, 1))}>Today</Button>
          <Button onClick={() => change(1)} title="Next month">
            ›
          </Button>
        </div>
      </div>
      {key && (
        <div className="inline-notice">
          ○ Draft · ● Scheduled · <span className="orange">■ Needs you</span>
        </div>
      )}
      <p className="orange">
        ◆ Plan ended.{" "}
        <Button href="/settings/billing" className="compact">
          Pick a plan
        </Button>
      </p>
      <p className="muted">Nothing scheduled in {month}.</p>
      <div className="calendar-grid">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
          <div className="calendar-weekday" key={d}>
            {d}
          </div>
        ))}
        {Array.from({ length: Math.ceil((start + total) / 7) * 7 }, (_, i) => {
          const d = i - start + 1;
          return d > 0 && d <= total ? (
            <button
              type="button"
              className={`calendar-day ${d === 24 && date.getMonth() === 9 && date.getFullYear() === 2026 ? "today" : ""}`}
              key={`${date.getFullYear()}-${date.getMonth()}-${d}`}
              onClick={() => setDay(d)}
              aria-label={`${d} ${month}, nothing scheduled`}
            >
              <DotText text={String(d)} height={12} />
              {d === 24 &&
                date.getMonth() === 9 &&
                date.getFullYear() === 2026 && <strong>Today</strong>}
            </button>
          ) : (
            <div className="calendar-blank" key={`blank-${d}`} />
          );
        })}
      </div>
      {day > 0 && (
        <Modal title={`${day} ${month}`} drawer onClose={() => setDay(0)}>
          <Empty
            title="Nothing scheduled"
            description="Your posts for this day will appear here."
          />
          <Button href="/studio/library">Choose a post from Library</Button>
          <Notice />
        </Modal>
      )}
    </>
  );
}
function Planner({
  campaignId,
  notify,
}: {
  campaignId: string;
  notify: (s: string) => void;
}) {
  const planningFetch = usePlanningFetch();
  const { generation } = usePlanningWorkspace();
  const generationRef = useRef(generation);
  const router = useRouter();
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [audiencesList, setAudiencesList] = useState<Audience[]>([]);
  const [angles, setAngles] = useState<
    Array<{
      id: string;
      name: string;
      description: string;
      version: number;
      active: boolean;
    }>
  >([]);
  const [accounts, setAccounts] = useState<
    Array<{
      id: string;
      label: string;
      connected: boolean;
      usable: boolean;
      version: string;
      kind: "organic" | "paid";
    }>
  >([]);
  const [objective, setObjective] = useState("");
  const [step, setStep] = useState(1);
  const [angleName, setAngleName] = useState("");
  const [angleDescription, setAngleDescription] = useState("");
  const [channel, setChannel] = useState("");
  const [format, setFormat] = useState("");
  const [pace, setPace] = useState("");
  const [captions, setCaptions] = useState<boolean | null>(null);
  const [audienceId, setAudienceId] = useState("");
  const [angleIds, setAngleIds] = useState<string[]>([]);
  const [accountIds, setAccountIds] = useState<Record<string, string[]>>({
    organic: [],
    paid: [],
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const labels = [
    "Angles",
    "Where it runs",
    "Accounts",
    "Format and pace",
    "Review",
  ];

  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const [campaignResult, audienceResult, goalResult] =
        await Promise.allSettled([
          planningFetch<Campaign>(`/api/planning/campaigns/${campaignId}`),
          planningFetch<{ items: Audience[] }>("/api/planning/audiences"),
          planningFetch<{ text: string } | null>("/api/planning/objective"),
        ]);
      if (campaignResult.status === "rejected") {
        throw campaignResult.reason;
      }
      const loaded = campaignResult.value;
      setCampaign(loaded);
      setStep(loaded.currentStep);
      if (audienceResult.status === "fulfilled")
        setAudiencesList(audienceResult.value.items);
      else
        setError("Campaign saved. Audience details are unavailable right now.");
      if (goalResult.status === "fulfilled")
        setObjective(loaded.objectiveText ?? goalResult.value?.text ?? "");
      else setObjective(loaded.objectiveText ?? "");
      setAudienceId(loaded.audienceId ?? "");
      setAngleIds(loaded.angleIds ?? []);
      setChannel(loaded.channel ?? "");
      setFormat(loaded.format ?? "");
      setPace(loaded.pace ?? "");
      setCaptions(loaded.spokenCaptions);
      setAccountIds({
        organic:
          loaded.accountRefs
            ?.filter((item) => item.kind === "organic")
            .map((item) => item.id) ?? [],
        paid:
          loaded.accountRefs
            ?.filter((item) => item.kind === "paid")
            .map((item) => item.id) ?? [],
      });
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Campaign could not load.",
      );
    } finally {
      setBusy(false);
    }
  }, [campaignId, planningFetch]);
  useEffect(() => {
    if (generationRef.current === generation) return;
    generationRef.current = generation;
    setCampaign(null);
    setAudiencesList([]);
    setAngles([]);
    setAccounts([]);
    setObjective("");
    setError("");
  }, [generation]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!audienceId) {
      setAngles([]);
      return;
    }
    void planningFetch<{ items: typeof angles }>(
      `/api/planning/angles?audienceId=${encodeURIComponent(audienceId)}`,
    ).then(
      (result) => setAngles(result.items),
      (cause: unknown) =>
        setError(
          cause instanceof Error ? cause.message : "Angles could not load.",
        ),
    );
  }, [audienceId, planningFetch]);
  useEffect(() => {
    const kinds =
      channel === "both" ? ["organic", "paid"] : channel ? [channel] : [];
    if (!kinds.length) {
      setAccounts([]);
      return;
    }
    void Promise.all(
      kinds.map((kind) =>
        planningFetch<{ items: typeof accounts }>(
          `/api/planning/accounts?kind=${kind}`,
        ).then((result) =>
          result.items.map((item) => ({
            ...item,
            kind: kind as "organic" | "paid",
          })),
        ),
      ),
    ).then(
      (parts) => setAccounts(parts.flat()),
      (cause: unknown) =>
        setError(
          cause instanceof Error
            ? cause.message
            : "Connected accounts could not load.",
        ),
    );
  }, [channel, planningFetch]);

  const save = async (nextStep = step) => {
    if (!campaign) return false;
    setBusy(true);
    setError("");
    try {
      const accountRefs = (
        Object.entries(accountIds) as Array<["organic" | "paid", string[]]>
      ).flatMap(([kind, ids]) =>
        ids.map((id) => ({
          kind,
          id,
          sourceVersion: accounts.find((item) => item.id === id)?.version ?? "",
        })),
      );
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
            accountRefs,
            channel: channel || null,
            format: format || null,
            pace: pace || null,
            spokenCaptions: captions,
            currentStep: nextStep,
          }),
        },
      );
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
      setCampaign(savedCampaign);
      if (nextStep !== step) setStep(nextStep);
      notify("Draft saved.");
      return savedCampaign;
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Draft could not save.",
      );
      return null;
    } finally {
      setBusy(false);
    }
  };
  const mutateTransition = async (
    action: "review" | "approve" | "revise" | "archive",
  ) => {
    if (!campaign) return;
    let transitionFrom = campaign;
    if (action === "review") {
      const saved = await save(5);
      if (!saved) return;
      transitionFrom = saved;
    }
    try {
      const result = await planningFetch<{
        campaign: Campaign;
        brief?: unknown;
      }>(`/api/planning/campaigns/${campaign.id}/${action}`, {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey() },
        body: JSON.stringify({
          expectedVersion: transitionFrom.version,
          ...(action === "approve"
            ? { briefId: transitionFrom.reviewBriefId }
            : {}),
        }),
      });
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
      setError(
        cause instanceof Error
          ? cause.message
          : `Could not ${action} campaign.`,
      );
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
  const selectedAngles = angles.filter((item) => angleIds.includes(item.id));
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
        {audience?.label ?? "Choose an audience"}
      </p>
      {error && (
        <div className="inline-notice" role="alert">
          {error}
        </div>
      )}
      {campaign.state !== "draft" ? (
        <section className="surface planner-step">
          <h2>
            {campaign.state === "review"
              ? "Brief submitted for review"
              : campaign.state === "approved"
                ? "Brief approved"
                : "Campaign archived"}
          </h2>
          <p>
            Approval preserves this brief revision. It does not schedule or
            publish content.
          </p>
          <dl>
            <dt>Goal</dt>
            <dd>{campaign.objectiveText}</dd>
            <dt>Audience</dt>
            <dd>{audience?.label ?? "Unavailable"}</dd>
            <dt>Angles</dt>
            <dd>{selectedAngles.map((item) => item.name).join(", ")}</dd>
            <dt>Channel</dt>
            <dd>{campaign.channel}</dd>
            <dt>Format</dt>
            <dd>{campaign.format}</dd>
            <dt>Pace</dt>
            <dd>{campaign.pace}</dd>
          </dl>
          <div className="inline">
            {campaign.state === "review" && (
              <Button onClick={() => void mutateTransition("approve")}>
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
        <div className="planner-layout">
          <section className="surface planner-step">
            <h2 className="label">
              {labels[step - 1]} · {step} of 5
            </h2>
            {step === 1 && (
              <>
                <h2>Choose an audience and five distinct angles</h2>
                <label>
                  Audience
                  <select
                    value={audienceId}
                    onChange={(event) => {
                      setAudienceId(event.target.value);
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
                {angles.map((angle) => (
                  <div className="info-row" key={angle.id}>
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        disabled={!angle.active}
                        checked={angleIds.includes(angle.id)}
                        onChange={(event) =>
                          setAngleIds(
                            event.target.checked
                              ? [...angleIds, angle.id]
                              : angleIds.filter((id) => id !== angle.id),
                          )
                        }
                      />
                      <span>
                        <strong>{angle.name}</strong>
                        <small>{angle.description}</small>
                      </span>
                    </label>
                  </div>
                ))}
                <form
                  onSubmit={async (event) => {
                    event.preventDefault();
                    if (!audienceId) return;
                    try {
                      const angle = await planningFetch<{ id: string }>(
                        "/api/planning/angles",
                        {
                          method: "POST",
                          headers: { "Idempotency-Key": idempotencyKey() },
                          body: JSON.stringify({
                            audienceId,
                            name: angleName,
                            description: angleDescription,
                          }),
                        },
                      );
                      setAngleIds([...angleIds, angle.id]);
                      setAngleName("");
                      setAngleDescription("");
                      const result = await planningFetch<{
                        items: typeof angles;
                      }>(
                        `/api/planning/angles?audienceId=${encodeURIComponent(audienceId)}`,
                      );
                      setAngles(result.items);
                    } catch (cause) {
                      setError(
                        cause instanceof Error
                          ? cause.message
                          : "Angle could not be saved.",
                      );
                    }
                  }}
                >
                  <label>
                    Angle name
                    <input
                      required
                      value={angleName}
                      maxLength={120}
                      onChange={(event) => setAngleName(event.target.value)}
                    />
                  </label>
                  <label>
                    What it says
                    <textarea
                      rows={2}
                      value={angleDescription}
                      maxLength={2000}
                      onChange={(event) =>
                        setAngleDescription(event.target.value)
                      }
                    />
                  </label>
                  <Button type="submit" disabled={!audienceId}>
                    Add angle
                  </Button>
                </form>
                <Button
                  onClick={async () => {
                    if (!audienceId) return;
                    try {
                      const request = await planningFetch<{ id: string }>(
                        "/api/planning/angle-suggestions",
                        {
                          method: "POST",
                          headers: { "Idempotency-Key": idempotencyKey() },
                          body: JSON.stringify({ audienceId }),
                        },
                      );
                      notify(
                        `Angle request ${request.id} was saved. Check its status before accepting suggestions.`,
                      );
                    } catch (cause) {
                      setError(
                        cause instanceof Error
                          ? cause.message
                          : "Angle request could not be saved.",
                      );
                    }
                  }}
                >
                  Suggest 5 angles
                </Button>
              </>
            )}
            {step === 2 && (
              <>
                <h2>Where should this campaign run?</h2>
                <Pills
                  items={["organic", "paid", "both"]}
                  value={channel}
                  onChange={setChannel}
                />
              </>
            )}
            {step === 3 && (
              <>
                <h2>Choose real connected accounts</h2>
                {accounts.length ? (
                  accounts.map((account) => (
                    <label
                      className="checkbox-row"
                      key={`${account.kind}:${account.id}`}
                    >
                      <input
                        type="checkbox"
                        disabled={!account.connected || !account.usable}
                        checked={(accountIds[account.kind] ?? []).includes(
                          account.id,
                        )}
                        onChange={(event) =>
                          setAccountIds({
                            ...accountIds,
                            [account.kind]: event.target.checked
                              ? [
                                  ...(accountIds[account.kind] ?? []),
                                  account.id,
                                ]
                              : (accountIds[account.kind] ?? []).filter(
                                  (id) => id !== account.id,
                                ),
                          })
                        }
                      />
                      {account.label} · {account.kind}
                      {!account.connected || !account.usable
                        ? " · unavailable"
                        : ""}
                    </label>
                  ))
                ) : (
                  <p>
                    Accounts load from Publishing. A missing account does not
                    prevent saving this draft, but it prevents review.
                  </p>
                )}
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
                  <dd>
                    {selectedAngles
                      .map((item) => `${item.name}: ${item.description}`)
                      .join(" · ") || "Not set"}
                  </dd>
                  <dt>Where</dt>
                  <dd>{channel || "Not set"}</dd>
                  <dt>Accounts</dt>
                  <dd>
                    {accounts
                      .filter((item) =>
                        accountIds[item.kind]?.includes(item.id),
                      )
                      .map((item) => item.label)
                      .join(", ") || "Not set"}
                  </dd>
                  <dt>Format</dt>
                  <dd>{format || "Not set"}</dd>
                  <dt>Pace</dt>
                  <dd>{pace || "Not set"}</dd>
                  <dt>Spoken captions</dt>
                  <dd>
                    {captions === null ? "Not set" : captions ? "On" : "Off"}
                  </dd>
                </dl>
                <p>
                  A draft is not approved, scheduled, published, or an ad
                  activation.
                </p>
                <div className="inline">
                  <Button onClick={() => void save(5)}>Save draft</Button>
                  <Button
                    className="dark"
                    onClick={() => void mutateTransition("review")}
                  >
                    Submit brief for review
                  </Button>
                </div>
              </>
            )}
            <div className="modal-actions">
              <Button
                disabled={step === 1 || busy}
                onClick={() => void save(step - 1)}
              >
                Back
              </Button>
              {step < 5 && (
                <Button
                  className="dark"
                  disabled={busy || (step === 1 && angleIds.length < 5)}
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
