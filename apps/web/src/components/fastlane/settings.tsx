"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import { BillingSettings } from "@/modules/billing/client/BillingSettings";
import {
  IdentityAccount,
  IdentityActivity,
  IdentityLanguage,
  IdentityMembers,
  IdentityNotifications,
  IdentityProfilePreferences,
  IdentityWorkspaces,
} from "@/modules/identity/client/settings";
import {
  idempotencyKey,
  usePlanningFetch,
  usePlanningWorkspace,
} from "@/modules/planning/client/api";
import { WarmedPanel } from "@/modules/provisioning/client/warmed-panel";
import { ConnectionsClient } from "@/modules/publishing/client/connections-client";
import { InfoRow, ThemeSwitch } from "./app";

import { settingsGroups } from "./data";
import {
  Button,
  Empty,
  Icon,
  Modal,
  PageHeader,
  Pills,
  Toggle,
  useStored,
} from "./ui";

type Props = {
  path: string;
  dark: boolean;
  setDark: (v: boolean) => void;
  notify: (s: string) => void;
};
export function Settings(props: Props) {
  const { path, dark, setDark, notify } = props;
  const slug = path.split("/")[2] || "";
  const title =
    settingsGroups.flatMap((g) => g.items).find((i) => i[2] === slug)?.[0] ||
    "Settings";
  const [modal, setModal] = useState("");
  const [tour, setTour] = useState(0);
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
              title="Tour of Slowlane"
              description="A one-minute look at Home, Strategy, Studio, Radar and Brand, led by Relay."
            >
              <Button
                onClick={() => {
                  setTour(0);
                  setModal("tour");
                }}
              >
                Replay the tour
              </Button>
            </InfoRow>
          </section>
        </>
      ) : slug === "billing" ? (
        <Billing />
      ) : slug === "account" ? (
        <Account notify={notify} />
      ) : slug === "workspaces" ? (
        <Workspaces notify={notify} />
      ) : slug === "members" ? (
        <Members notify={notify} />
      ) : slug === "activity" ? (
        <Activity />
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
      ) : slug === "api" ? (
        <Api />
      ) : slug === "warmed-accounts" ? (
        <Warmed />
      ) : null}
      {modal === "tour" && (
        <Modal
          title={`Tour of Slowlane · ${tour + 1} of 5`}
          onClose={() => setModal("")}
        >
          <h2>{["Home", "Strategy", "Studio", "Radar", "Brand"][tour]}</h2>
          <p>
            {
              [
                "The one thing that needs you, your pace, and what Relay is doing.",
                "Plan campaigns for your audience and see what’s coming up in your calendar.",
                "Pick a format, make a post, and find every piece in your Library.",
                "See the Meta ads your competitors are running.",
                "The facts, products and voice Relay uses before making anything.",
              ][tour]
            }
          </p>
          <div className="modal-actions">
            <Button
              href={["/home", "/strategy", "/studio", "/radar", "/brand"][tour]}
            >
              Open page
            </Button>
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

function usePlanningPreferences() {
  const planningFetch = usePlanningFetch();
  const { generation, isCurrent } = usePlanningWorkspace();
  const [preferences, setPreferences] =
    useState<PersistedPlanningPreferences | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const version = useRef(0);
  const queue = useRef(Promise.resolve());
  useEffect(() => {
    setPreferences(null);
    setError("");
    version.current = 0;
    queue.current = Promise.resolve();
    const requestedGeneration = generation;
    void planningFetch<PersistedPlanningPreferences>(
      "/api/planning/preferences",
    ).then(
      (value) => {
        if (!isCurrent(requestedGeneration)) return;
        setPreferences(value);
        version.current = value.version;
      },
      (cause: unknown) => {
        if (isCurrent(requestedGeneration))
          setError(
            cause instanceof Error
              ? cause.message
              : "Preferences could not load.",
          );
      },
    );
  }, [generation, planningFetch, isCurrent]);
  const save = (patch: Partial<PersistedPlanningPreferences>) => {
    const requestedGeneration = generation;
    setPreferences((current) => (current ? { ...current, ...patch } : current));
    setSaving(true);
    queue.current = queue.current
      .then(async () => {
        if (!isCurrent(requestedGeneration)) return;
        const saved = await planningFetch<PersistedPlanningPreferences>(
          "/api/planning/preferences",
          {
            method: "PATCH",
            headers: { "Idempotency-Key": idempotencyKey() },
            body: JSON.stringify({
              expectedVersion: version.current,
              ...patch,
            }),
          },
        );
        if (!isCurrent(requestedGeneration)) return;
        version.current = saved.version;
        setPreferences(saved);
        setError("");
      })
      .catch((cause: unknown) => {
        if (isCurrent(requestedGeneration))
          setError(
            cause instanceof Error
              ? cause.message
              : "Preference could not save.",
          );
      })
      .finally(() => {
        if (isCurrent(requestedGeneration)) setSaving(false);
      });
  };
  return { preferences, error, saving, save };
}

function PostChoices() {
  const { preferences: prefs, error, saving, save } = usePlanningPreferences();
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
        <p role={error ? "alert" : "status"}>
          {error || "Loading saved post preferences…"}
        </p>
      </section>
    );
  return (
    <>
      <p>
        Changes save to this workspace. Only new downstream content uses these
        preferences. {saving ? "Saving…" : ""}
      </p>
      {error && <p role="alert">{error}</p>}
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
        <p>The words Relay puts on a new video as they are spoken.</p>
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
    </>
  );
}

function PostLabels() {
  const { preferences: prefs, error, save } = usePlanningPreferences();
  if (!prefs)
    return (
      <section className="surface">
        <p role={error ? "alert" : "status"}>
          {error || "Loading saved post label preferences…"}
        </p>
      </section>
    );
  return (
    <section className="surface">
      <h2 className="label">Post labels</h2>
      <p>
        Saved as preferences for new work. Platform-required labels still apply.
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
        Changing a preference does not change existing content or send anything
        to a platform.
      </p>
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
  const { generation } = usePlanningWorkspace();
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
              : "Relay policies could not load.",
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
    }
    void load();
  }, [generation, load]);
  const update = async (
    place: (typeof policyPlaces)[number],
    enabled: boolean,
    dailyLimit: number,
  ) => {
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
      setPolicies((current) => [
        ...current.filter((item) => item.place !== place),
        saved,
      ]);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Relay policy could not save.",
      );
    } finally {
      setBusy("");
    }
  };
  return (
    <section className="surface">
      <h2 className="label">Relay approval policies</h2>
      <p>
        These saved preferences do not post or schedule anything. Publishing
        checks the current approval and account rules before any later
        execution.
      </p>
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
                disabled={!enabled || busy === place}
                onChange={(event) => {
                  const next = Number(event.target.value);
                  if (Number.isInteger(next) && next >= 1 && next <= 10)
                    void update(place, enabled, next);
                }}
              />
            </label>
            <Toggle
              label={`Enable ${policyLabels[place]} policy`}
              value={enabled}
              onChange={(value) => void update(place, value, dailyLimit)}
            />
          </InfoRow>
        );
      })}
    </section>
  );
}
function Account({ notify: _notify }: { notify: (s: string) => void }) {
  const [attribution, setAttribution] = useStored("attribution", true);
  const [modal, setModal] = useState("");
  return (
    <>
      <IdentityAccount />
      <IdentityProfilePreferences />
      <section className="surface section-space">
        <h2 className="label">Privacy</h2>
        <InfoRow
          title="Ad attribution"
          description="Used to connect signups and subscription payments to ads. Turning it off clears saved click data and stops pending ad events. Product analytics stay on, and events already sent cannot be recalled."
        >
          <span>{attribution ? "Allowed" : "Off"}</span>
          <Toggle
            label="Ad attribution"
            value={attribution}
            onChange={setAttribution}
          />
        </InfoRow>
      </section>
      <section className="surface section-space">
        <h2 className="label">Classic app</h2>
        <p>
          The classic app stays open for this workspace until its sunset. The
          date is not set yet.
        </p>
        <Button onClick={() => setModal("Classic app")}>Back to classic</Button>
      </section>
      <section className="surface section-space">
        <h2 className="label">Your account</h2>
        <InfoRow
          title="Delete your account"
          description="Removes you, and every workspace you own. You confirm by typing your email."
        >
          <Button className="danger" onClick={() => setModal("Delete account")}>
            Delete account
          </Button>
        </InfoRow>
      </section>
      {modal && (
        <Modal title={modal} onClose={() => setModal("")}>
          <p>
            {modal === "Classic app"
              ? "The classic Slowlane app is a separate application. This replica covers the current interface."
              : "Account security and session actions require a live authentication service. This local replica does not change your source account."}
          </p>
          <Button onClick={() => setModal("")}>Done</Button>
        </Modal>
      )}
    </>
  );
}
function Workspaces({ notify }: { notify: (s: string) => void }) {
  return <IdentityWorkspaces notify={notify} />;
}
function Members({ notify }: { notify: (s: string) => void }) {
  return <IdentityMembers notify={notify} />;
}
function Activity() {
  return <IdentityActivity />;
}

function Integrations({
  path,
  notify,
}: {
  path: string;
  notify: (s: string) => void;
}) {
  if (path.endsWith("ad-account"))
    return (
      <section className="surface">
        <h2>Meta ad account</h2>
        <p>Relay runs paid posts from it.</p>
        <Empty
          title="Connect a Meta ad account"
          description="Available on paid plans."
        >
          <Button href="/settings/billing">See plans</Button>
        </Empty>
      </section>
    );
  return (
    <>
      <ConnectionsClient notify={notify} />
      <section className="surface section-space">
        <h2 className="label">Ads</h2>
        <InfoRow
          title="Meta ad account"
          description="Relay runs paid posts from it"
        >
          <Button href="/settings/integrations/ad-account">
            On paid plans ›
          </Button>
        </InfoRow>
      </section>
    </>
  );
}
function Api() {
  return (
    <section className="surface">
      <h2>API access status unavailable</h2>
      <p>
        API access can be shown after this workspace’s plan and entitlements are
        verified.
      </p>
      <InfoRow title="API docs" description="Endpoints, sign-in and examples">
        <Button href="https://developers.usefastlane.ai/">Open docs ↗</Button>
      </InfoRow>
      <InfoRow
        title="Agent skill"
        description="SKILL.md lets Claude Code, Codex or any Markdown agent use the API"
      >
        <Button href="https://app.usefastlane.ai/SKILL.md">Open skill ↗</Button>
      </InfoRow>
    </section>
  );
}
function Warmed() {
  return <WarmedPanel />;
}
function Billing() {
  const { request } = useWorkspaceApi();
  return <BillingSettings request={request} />;
}
