"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  useWorkspace,
  type WorkspaceState,
} from "@/components/providers/workspace-provider";
import { PaidAdvertisingSettings } from "@/modules/advertising/presentation/paid-advertising-settings";
import { PilotUsagePanel } from "@/modules/billing/client/PilotUsage";
import {
  IdentityAccount,
  IdentityLanguage,
  IdentityMembers,
  IdentityNotifications,
  IdentityWorkspaces,
} from "@/modules/identity/client/settings";
import {
  idempotencyKey,
  usePlanningFetch,
  usePlanningWorkspace,
} from "@/modules/planning/client/api";
import { ExistingAccountSetup } from "@/modules/provisioning/client/existing-account-setup";
import { InfoRow, ThemeSwitch } from "./app";

import { settingsGroups } from "./data";
import { Button, Icon, Modal, PageHeader, Pills, Toggle } from "./ui";

const tourSteps = [
  {
    title: "Home",
    description: "See your workspace overview and recent chats.",
    href: "/home",
  },
  {
    title: "Strategy",
    description: "Plan campaigns and review briefs in this workspace.",
    href: "/strategy",
  },
  {
    title: "Studio",
    description: "Explore creative tools and their current availability.",
    href: "/studio",
  },
  {
    title: "Radar",
    description: "Review public competitor observations and research.",
    href: "/radar",
  },
  {
    title: "Brand",
    description: "Review the brand context available in this workspace.",
    href: "/brand",
  },
] as const;

function tourScopeKey(state: WorkspaceState, path: string): string {
  return JSON.stringify([
    state.status,
    state.actor?.id ?? null,
    state.selectedWorkspace?.id ?? null,
    state.generation,
    path,
  ]);
}

type Props = {
  path: string;
  dark: boolean;
  setDark: (v: boolean) => void;
  notify: (s: string) => void;
};
export function Settings(props: Props) {
  const { path, dark, setDark, notify } = props;
  const workspace = useWorkspace();
  const activeTourScope = tourScopeKey(workspace.current(), path);
  const slug = path.split("/")[2] || "";
  const canonicalSlug =
    slug === "warmed" || slug === "warmed-accounts" ? "account-setup" : slug;
  const title =
    settingsGroups
      .flatMap((g) => g.items)
      .find((i) => i[2] === canonicalSlug)?.[0] || "Settings";
  const [modal, setModal] = useState("");
  const [tour, setTour] = useState(0);
  const [capturedTourScope, setCapturedTourScope] = useState("");
  const tourOpen = modal === "tour" && capturedTourScope === activeTourScope;
  useEffect(() => {
    if (modal === "tour" && !tourOpen) setModal("");
  }, [modal, tourOpen]);
  const openTour = () => {
    const current = workspace.current();
    if (
      current.status !== "ready" ||
      !current.actor ||
      !current.selectedWorkspace ||
      tourScopeKey(current, path) !== activeTourScope
    )
      return;
    setTour(0);
    setCapturedTourScope(activeTourScope);
    setModal("tour");
  };
  return (
    <div
      className={`settings-page ${slug === "billing" ? "billing-page" : ""}`}
    >
      {slug && (
        <Link href="/settings" className="back-link">
          ‹ Settings
        </Link>
      )}
      <PageHeader title={title}>
        {!slug && <ThemeSwitch dark={dark} setDark={setDark} />}
      </PageHeader>
      {!slug ? (
        <>
          <div className="settings-sections">
            {settingsGroups.map((group) => (
              <section key={group.title}>
                <h2 className="label">{group.title}</h2>
                <div className="surface settings-links">
                  {group.items.map(([name, description, key]) => (
                    <Link href={`/settings/${key}`} key={key}>
                      <span>
                        <strong>{name}</strong>
                        <p>{description}</p>
                      </span>
                      <Icon name="chevron" size={16} />
                    </Link>
                  ))}
                </div>
              </section>
            ))}
          </div>
          <section className="surface section-space">
            <InfoRow
              title="Tour of Pitstop"
              description="A short, static guide to five workspace sections."
            >
              <Button onClick={openTour}>Replay the tour</Button>
            </InfoRow>
          </section>
        </>
      ) : slug === "pilot" ? (
        <PilotUsagePanel />
      ) : slug === "members" ? (
        <IdentityMembers notify={notify} />
      ) : ["billing", "api", "activity"].includes(slug) ? (
        <DeferredSettings slug={slug} />
      ) : slug === "account" ? (
        <Account />
      ) : slug === "workspaces" ? (
        <Workspaces notify={notify} />
      ) : slug === "post-choices" ? (
        <PostChoices />
      ) : slug === "agent" ? (
        <Agent />
      ) : slug === "notifications" ? (
        <Notifications />
      ) : slug === "post-labels" ? (
        <PostLabels />
      ) : slug === "language" ? (
        <Language />
      ) : slug === "integrations" ? (
        <Integrations path={path} notify={notify} />
      ) : canonicalSlug === "account-setup" ? (
        <AccountSetup notify={notify} />
      ) : null}
      {tourOpen && (
        <Modal
          title={`Tour of Pitstop · ${tour + 1} of 5`}
          onClose={() => setModal("")}
        >
          <h2>{tourSteps[tour].title}</h2>
          <p>{tourSteps[tour].description}</p>
          <div className="modal-actions">
            <Button href={tourSteps[tour].href}>Open page</Button>
            <Button
              className="dark"
              onClick={() => (tour < 4 ? setTour(tour + 1) : setModal(""))}
            >
              {tour < 4 ? "Next" : "Done"}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
function Language() {
  return <IdentityLanguage />;
}
function Notifications() {
  return <IdentityNotifications />;
}
type PersistedPlanningPreferences = {
  version: number;
  people: "anyone" | "women" | "men";
  businessName: "never" | "sometimes" | "always";
  influencers: "never" | "sometimes" | "often";
  captionStyle: "classic" | "outline" | "yellow_pop" | "headline" | "off";
  textStyles: string[];
  tiktokAiLabel: boolean;
  warmedAdLabel: boolean;
};
type PersistedRelayPolicy = {
  place: string;
  enabled: boolean;
  dailyLimit: number;
  version: number;
};
const styleNames: Record<string, string> = {
  tiktok_classic: "TikTok classic",
  bold_impact: "Bold impact",
  snapchat: "Snapchat",
  white_box: "White box",
  yellow_pop: "Yellow pop",
  clean_karaoke: "Clean karaoke",
  script_playful: "Script playful",
};

function preferenceFrame(scope: string, ready: boolean) {
  return {
    scope,
    ready,
    version: 0,
    blocked: false,
    reading: false,
    pending: 0,
    edit: 0,
    read: 0,
    queue: Promise.resolve(),
  };
}
function usePlanningPreferences() {
  const planningFetch = usePlanningFetch();
  const workspace = useWorkspace();
  const generation = workspace.generation;
  const currentWorkspace = useRef(workspace.current);
  currentWorkspace.current = workspace.current;
  const request = useRef(planningFetch);
  request.current = planningFetch;
  const scope = JSON.stringify([
    workspace.status,
    workspace.actor?.id,
    workspace.selectedWorkspace?.id,
    generation,
  ]);
  const frameRef = useRef(preferenceFrame(scope, workspace.status === "ready"));
  if (frameRef.current.scope !== scope)
    frameRef.current = preferenceFrame(scope, workspace.status === "ready");
  const frame = frameRef.current;
  const [owner, setOwner] = useState<typeof frame | null>(null);
  const [preferences, setPreferences] =
    useState<PersistedPlanningPreferences | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  const alive = useRef(true);
  const valid = useCallback((candidate: typeof frame) => {
    const current = currentWorkspace.current();
    return (
      alive.current &&
      frameRef.current === candidate &&
      current.status === "ready" &&
      Boolean(current.actor && current.selectedWorkspace) &&
      JSON.stringify([
        current.status,
        current.actor?.id,
        current.selectedWorkspace?.id,
        current.generation,
      ]) === candidate.scope
    );
  }, []);
  const load = useCallback(
    async (candidate: typeof frame, initial = false) => {
      if (!valid(candidate) || candidate.pending > 0 || candidate.reading)
        return;
      const attempt = ++candidate.read;
      candidate.reading = true;
      candidate.blocked = true;
      setOwner(candidate);
      setLoading(true);
      if (initial) {
        setPreferences(null);
        setError("");
        setSaving(false);
      }
      try {
        const saved = await request.current<PersistedPlanningPreferences>(
          "/api/planning/preferences",
        );
        if (!valid(candidate) || candidate.read !== attempt) return;
        candidate.version = saved.version;
        candidate.blocked = false;
        setPreferences(saved);
        setError("");
      } catch (cause) {
        if (valid(candidate) && candidate.read === attempt)
          setError(
            cause instanceof Error
              ? cause.message
              : "Preferences could not load.",
          );
      } finally {
        if (candidate.read === attempt) candidate.reading = false;
        if (valid(candidate) && candidate.read === attempt) setLoading(false);
      }
    },
    [valid],
  );
  useEffect(() => {
    alive.current = true;
    if (frame.ready) void load(frame, true);
    return () => {
      alive.current = false;
      frame.read++;
      frame.reading = false;
    };
  }, [frame, load]);
  const save = (patch: Partial<PersistedPlanningPreferences>) => {
    if (!valid(frame) || owner !== frame || !preferences || frame.reading)
      return;
    setPreferences((current) => (current ? { ...current, ...patch } : current));
    const edit = ++frame.edit;
    if (frame.blocked) return;
    frame.pending++;
    setSaving(true);
    frame.queue = frame.queue
      .then(async () => {
        if (!valid(frame) || frame.blocked) return;
        try {
          const saved = await request.current<PersistedPlanningPreferences>(
            "/api/planning/preferences",
            {
              method: "PATCH",
              headers: { "Idempotency-Key": idempotencyKey() },
              body: JSON.stringify({
                expectedVersion: frame.version,
                ...patch,
              }),
            },
          );
          if (!valid(frame)) return;
          frame.version = saved.version;
          if (frame.edit === edit) setPreferences(saved);
          setError("");
        } catch (cause) {
          if (!valid(frame)) return;
          frame.blocked = true;
          setError(
            cause instanceof Error
              ? cause.message
              : "Preference could not save.",
          );
        }
      })
      .finally(() => {
        frame.pending--;
        if (valid(frame)) setSaving(frame.pending > 0);
      });
  };
  const current = owner === frame && valid(frame);
  return {
    preferences: current ? preferences : null,
    saving: current && saving,
    save,
    recovery: {
      error: current ? error : "",
      loading: !current || loading,
      saving: current && saving,
      hasDraft: current && preferences !== null,
      reload: () => {
        void load(frame);
      },
    },
  };
}
function PreferenceRecovery({
  error,
  loading,
  saving,
  hasDraft,
  reload,
}: {
  error: string;
  loading: boolean;
  saving: boolean;
  hasDraft: boolean;
  reload: () => void;
}) {
  if (!error && !loading) return null;
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {loading && <p role="status">Loading saved preferences…</p>}
      {error && (
        <>
          {hasDraft && (
            <p>
              Your unsaved choices are still shown. Reloading discards these
              changes.
            </p>
          )}
          <Button disabled={loading || saving} onClick={reload}>
            Reload saved preferences
          </Button>
        </>
      )}
    </>
  );
}

function PostChoices() {
  const {
    preferences: prefs,
    saving,
    save,
    recovery,
  } = usePlanningPreferences();
  const values = [
    {
      title: "Who appears",
      description:
        "The people in new hooks, remixes, studio videos and influencer content.",
      key: "people" as const,
      options: ["anyone", "women", "men"],
      labels: ["Anyone", "Women only", "Men only"],
    },
    {
      title: "Name your business",
      description: "How often new captions and scripts mention your business.",
      key: "businessName" as const,
      options: ["never", "sometimes", "always"],
      labels: ["Never", "Sometimes", "Always"],
    },
    {
      title: "Your influencers",
      description: "How often influencers appear in new content.",
      key: "influencers" as const,
      options: ["never", "sometimes", "often"],
      labels: ["Never", "Sometimes", "Often"],
    },
  ];
  if (!prefs)
    return (
      <section className="surface section-space">
        <PreferenceRecovery {...recovery} />
      </section>
    );
  return (
    <fieldset
      disabled={recovery.loading}
      style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
    >
      <p>
        Changes save to this workspace. Only new downstream content uses these
        preferences. {saving ? "Saving…" : ""}
      </p>
      <PreferenceRecovery {...recovery} />
      <section className="surface section-space">
        <h2 className="label">Who and what your posts show</h2>
        {values.map((field) => (
          <InfoRow
            key={field.key}
            title={field.title}
            description={field.description}
          >
            <Pills
              items={field.labels}
              value={field.labels[field.options.indexOf(prefs[field.key])]}
              onChange={(label) =>
                save({
                  [field.key]: field.options[field.labels.indexOf(label)],
                } as Partial<PersistedPlanningPreferences>)
              }
            />
          </InfoRow>
        ))}
      </section>
      <section className="surface section-space">
        <h2 className="label">Text on your posts</h2>
        <h2>Spoken captions</h2>
        <p>The words Guido puts on a new video as they are spoken.</p>
        <div className="caption-choices">
          {["classic", "outline", "yellow_pop", "headline", "off"].map(
            (style) => (
              <button
                type="button"
                className={prefs.captionStyle === style ? "selected" : ""}
                onClick={() =>
                  save({
                    captionStyle:
                      style as PersistedPlanningPreferences["captionStyle"],
                  })
                }
                key={style}
                aria-pressed={prefs.captionStyle === style}
              >
                <span
                  className={`caption-preview ${style.replaceAll("_", "-")}`}
                >
                  {style === "off" ? "Off" : "Your words here"}
                </span>
                <strong>{style.replaceAll("_", " ")}</strong>
              </button>
            ),
          )}
        </div>
        <h3>Post text style</h3>
        <p>Choose the styles the Creative domain may use for new content.</p>
        <div className="pills">
          {Object.entries(styleNames).map(([key, label]) => (
            <button
              className={`button pill ${prefs.textStyles.includes(key) ? "dark" : ""}`}
              type="button"
              aria-pressed={prefs.textStyles.includes(key)}
              key={key}
              onClick={() =>
                save({
                  textStyles: prefs.textStyles.includes(key)
                    ? prefs.textStyles.filter((item) => item !== key)
                    : [...prefs.textStyles, key],
                })
              }
            >
              {label}
            </button>
          ))}
        </div>
      </section>
      <p className="muted">
        Existing posts are unchanged. These settings do not create content or
        publish it.
      </p>
    </fieldset>
  );
}

function PostLabels() {
  const { preferences: prefs, save, recovery } = usePlanningPreferences();
  if (!prefs)
    return (
      <section className="surface">
        <PreferenceRecovery {...recovery} />
      </section>
    );
  return (
    <section className="surface">
      <fieldset
        disabled={recovery.loading}
        style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
      >
        <h2 className="label">Post labels</h2>
        <PreferenceRecovery {...recovery} />
        <p>
          Saved as preferences for new work. Platform-required labels still
          apply.
        </p>
        <InfoRow
          title="TikTok"
          description="Preference for the made-with-AI label on eligible new content."
        >
          <span>{prefs.tiktokAiLabel ? "On" : "Off"}</span>
          <Toggle
            label="TikTok made with AI label"
            value={prefs.tiktokAiLabel}
            onChange={(value) => save({ tiktokAiLabel: value })}
          />
        </InfoRow>
        <InfoRow
          title="Instagram"
          description="Instagram labels are not sent by Planning."
        >
          <span className="tag">Platform-managed</span>
        </InfoRow>
        <InfoRow
          title="YouTube"
          description="Planning does not set YouTube labels."
        >
          <span className="tag">Unavailable</span>
        </InfoRow>
        <InfoRow
          title="Warmed accounts"
          description="Preference for the ad disclosure label on new warmed-account work."
        >
          <span>{prefs.warmedAdLabel ? "On" : "Off"}</span>
          <Toggle
            label="Warmed accounts disclose as ads"
            value={prefs.warmedAdLabel}
            onChange={(value) => save({ warmedAdLabel: value })}
          />
        </InfoRow>
        <p>
          Changing a preference does not change existing content or send
          anything to a platform.
        </p>
      </fieldset>
    </section>
  );
}

const policyPlaces = [
  "tiktok_direct",
  "tiktok_inbox",
  "instagram",
  "youtube",
  "warmed_tiktok",
  "warmed_instagram",
  "linkedin",
] as const;
const policyLabels: Record<(typeof policyPlaces)[number], string> = {
  tiktok_direct: "TikTok (direct)",
  tiktok_inbox: "TikTok (inbox)",
  instagram: "Instagram",
  youtube: "YouTube",
  warmed_tiktok: "Warmed TikTok",
  warmed_instagram: "Warmed Instagram",
  linkedin: "LinkedIn",
};
function Agent() {
  const planningFetch = usePlanningFetch();
  const workspace = useWorkspace();
  const { generation, workspaceId } = usePlanningWorkspace();
  const canManage =
    workspace.status === "ready" &&
    workspace.selectedWorkspace?.role === "owner";
  const canManageCurrentScope = () => {
    const current = workspace.current();
    return (
      current.status === "ready" &&
      current.selectedWorkspace?.role === "owner" &&
      current.selectedWorkspace.id === workspaceId &&
      current.generation === generation
    );
  };
  const generationRef = useRef(generation);
  const [policies, setPolicies] = useState<PersistedRelayPolicy[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const load = useCallback(
    () =>
      planningFetch<{ items: PersistedRelayPolicy[] }>(
        "/api/planning/relay-policies",
      ).then(
        (page) => {
          setPolicies(page.items);
          setError("");
        },
        (cause: unknown) =>
          setError(
            cause instanceof Error
              ? cause.message
              : "Guido policies could not load.",
          ),
      ),
    [planningFetch],
  );
  useEffect(() => {
    const changed = generationRef.current !== generation;
    generationRef.current = generation;
    if (changed) {
      setPolicies([]);
      setError("");
      setBusy("");
    }
    void load();
  }, [generation, load]);
  const update = async (
    place: (typeof policyPlaces)[number],
    enabled: boolean,
    dailyLimit: number,
  ) => {
    if (!canManageCurrentScope()) return;
    const generationAtStart = generation;
    const existing = policies.find((policy) => policy.place === place);
    setBusy(place);
    setError("");
    try {
      const saved = await planningFetch<PersistedRelayPolicy>(
        `/api/planning/relay-policies/${place}`,
        {
          method: "PATCH",
          headers: { "Idempotency-Key": idempotencyKey() },
          body: JSON.stringify({
            expectedVersion: existing?.version ?? 0,
            enabled,
            dailyLimit,
          }),
        },
      );
      if (!canManageCurrentScope()) return;
      setPolicies((current) => [
        ...current.filter((item) => item.place !== place),
        saved,
      ]);
    } catch (cause) {
      if (!canManageCurrentScope()) return;
      setError(
        cause instanceof Error ? cause.message : "Guido policy could not save.",
      );
    } finally {
      if (workspace.current().generation === generationAtStart) setBusy("");
    }
  };
  return (
    <section className="surface">
      <h2 className="label">Guido approval policies</h2>
      <p>
        These saved preferences do not post or schedule anything. Publishing
        checks the current approval and account rules before any later
        execution.
      </p>
      {!canManage && (
        <p className="muted">
          Workspace owners can change Guido approval policies.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {policyPlaces.map((place) => {
        const policy = policies.find((item) => item.place === place);
        const enabled = policy?.enabled ?? false;
        const dailyLimit = policy?.dailyLimit ?? 1;
        return (
          <InfoRow
            key={place}
            title={policyLabels[place]}
            description="Publishing must confirm a connected compatible account before this preference can be enabled."
          >
            <span>
              {enabled ? "Approval policy enabled" : "Approval required"}
            </span>
            <label>
              Daily limit
              <input
                type="number"
                min="1"
                max="10"
                value={dailyLimit}
                disabled={!canManage || !enabled || busy === place}
                onChange={(event) => {
                  const next = Number(event.target.value);
                  if (Number.isInteger(next) && next >= 1 && next <= 10)
                    void update(place, enabled, next);
                }}
              />
            </label>
            {canManage && (
              <Toggle
                label={`Enable ${policyLabels[place]} policy`}
                value={enabled}
                onChange={(value) => void update(place, value, dailyLimit)}
              />
            )}
          </InfoRow>
        );
      })}
    </section>
  );
}
function Account() {
  return (
    <>
      <IdentityAccount />
      <DeferredSettings slug="account-administration" />
    </>
  );
}
function Workspaces({ notify }: { notify: (s: string) => void }) {
  return <IdentityWorkspaces notify={notify} />;
}
function DeferredSettings({ slug }: { slug: string }) {
  const label =
    slug === "members"
      ? "Workspace members"
      : slug === "activity"
        ? "Workspace activity"
        : slug === "account-administration"
          ? "Account administration"
          : slug === "api"
            ? "API access"
            : "Billing";
  return (
    <section className="surface section-space">
      <h2 className="label">{label}</h2>
      <p>This feature is unavailable during the pilot.</p>
    </section>
  );
}

function Integrations({
  path,
  notify,
}: {
  path: string;
  notify: (s: string) => void;
}) {
  if (path.endsWith("ad-account")) return <PaidAdvertisingSettings />;
  return (
    <>
      <ExistingAccountSetup notify={notify} />
      <section className="surface section-space">
        <h2 className="label">Ads</h2>
        <InfoRow
          title="Meta ad account"
          description="Guido runs paid posts from it"
        >
          <Button href="/settings/integrations/ad-account">
            Open ad account settings ›
          </Button>
        </InfoRow>
      </section>
    </>
  );
}
function AccountSetup({ notify }: { notify: (s: string) => void }) {
  return <ExistingAccountSetup notify={notify} />;
}
