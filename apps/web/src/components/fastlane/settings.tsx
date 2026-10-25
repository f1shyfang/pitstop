"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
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
import { InfoRow, ThemeSwitch } from "./app";

import { settingsGroups } from "./data";
import {
  Button,
  DotText,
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
        <Billing notify={notify} />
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
        <Warmed notify={notify} />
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
  const [modal, setModal] = useState("");
  const [visits, setVisits] = useStored("websiteVisits", false);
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
      <section className="surface section-space">
        <h2 className="label">Where Relay posts · 1 of 0 connected</h2>
        {["TikTok", "Instagram", "YouTube", "LinkedIn"].map((platform, i) => (
          <InfoRow
            key={platform}
            title={platform}
            description={
              i === 0
                ? "@harbourhack · Connected"
                : `Your plan's connection limit is reached${i === 3 ? ". LinkedIn connections expire every 60 days; you will be prompted to reconnect." : ""}`
            }
          >
            {i === 0 ? (
              <Button onClick={() => setModal("TikTok accounts")}>
                Manage TikTok accounts
              </Button>
            ) : (
              <Button href="/settings/billing">Upgrade</Button>
            )}
          </InfoRow>
        ))}
        <p>
          Ready-made accounts we run for you have their own page in Settings.
        </p>
        <Button href="/settings/warmed-accounts">Warmed accounts ›</Button>
      </section>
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
      <section className="surface section-space">
        <h2 className="label">Your website</h2>
        <InfoRow
          title="Website visits"
          description="A small script counts visits so Analytics can show them"
        >
          <Button onClick={() => setVisits(!visits)}>
            {visits ? "Turn off" : "Turn on"}
          </Button>
        </InfoRow>
        {visits && (
          <>
            <p>
              Add this snippet to your website to connect visit tracking. The
              replica does not send tracking events.
            </p>
            <pre>
              {
                '<script src="https://app.usefastlane.ai/tracker.js" data-workspace="harbourhack" async></script>'
              }
            </pre>
            <Button
              onClick={() => {
                navigator.clipboard?.writeText(
                  '<script src="https://app.usefastlane.ai/tracker.js" data-workspace="harbourhack" async></script>',
                );
                notify("Snippet copied");
              }}
            >
              Copy snippet
            </Button>
          </>
        )}
      </section>
      <h2 className="label">Missing a platform?</h2>
      <Button onClick={() => setModal("Request a platform")}>
        Request a platform
      </Button>
      {modal && (
        <Modal title={modal} onClose={() => setModal("")}>
          {modal === "TikTok accounts" ? (
            <>
              <InfoRow title="@harbourhack" description="Connected">
                <span className="tag">TikTok</span>
              </InfoRow>
              <Button href="/settings/billing">Connect another account</Button>
            </>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                notify("Platform request saved locally. Nothing sent.");
                setModal("");
              }}
            >
              <label>
                Which platform?
                <input required placeholder="Platform name" />
              </label>
              <label>
                Tell us more
                <textarea rows={3} />
              </label>
              <Button type="submit" className="dark">
                Save request
              </Button>
            </form>
          )}
        </Modal>
      )}
    </>
  );
}
function Api() {
  return (
    <section className="surface">
      <p>API keys let your own apps and scripts use Slowlane.</p>
      <h2>Keys come with a paid plan</h2>
      <p>Pick a plan to make keys for your own apps and scripts.</p>
      <Button href="/settings/billing" className="dark">
        See plans
      </Button>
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
function Warmed({ notify }: { notify: (s: string) => void }) {
  const [tab, setTab] = useState("TikTok");
  return (
    <>
      <p>
        Ready-made social accounts a real person has already been using, so the
        platform shows your posts to the right people from day one.
      </p>
      <Pills items={["TikTok", "Instagram"]} value={tab} onChange={setTab} />
      <Empty
        title={`No warmed ${tab} accounts yet`}
        description="Ready-to-post accounts, warmed up for your audience."
      >
        <Button
          onClick={() => notify("Warmed accounts require a live Slowlane plan")}
        >
          Get a warmed account
        </Button>
      </Empty>
      <Button href="/settings/billing">See plans</Button>
    </>
  );
}
function Billing({ notify }: { notify: (s: string) => void }) {
  const [yearly, setYearly] = useState("Monthly");
  const [features, setFeatures] = useState(false);
  const [size, setSize] = useState(999);
  const [checkout, setCheckout] = useState("");
  const [feedback, setFeedback] = useState("");
  const plans = [
    {
      name: "Starter",
      description: "One brand, finding its rhythm.",
      price: 29,
      statics: "100",
      videos: "6",
      credits: "500",
      fuel: "Light planning",
    },
    {
      name: "Growth",
      description: "Posting every day, across your channels.",
      price: 79,
      statics: "400",
      videos: "25",
      credits: "2,000",
      fuel: "4x Starter",
    },
    {
      name: "Pro",
      description: "Teams and agencies running many brands.",
      price: 199,
      statics: "1,500",
      videos: "93",
      credits: "7,500",
      fuel: "5x Starter",
    },
  ];
  return (
    <>
      <section className="surface ended-banner">
        <h2>
          <span className="status-badge">◆ Plan ended</span> Your plan has
          ended.
        </h2>
        <p>
          Relay has stopped and nothing publishes. Your content, settings and
          connected accounts are all still here. Pick a plan to keep going.
        </p>
      </section>
      <div className="billing-period">
        <Pills
          items={["Monthly", "Yearly SAVE 30%"]}
          value={yearly}
          onChange={setYearly}
        />
      </div>
      <div className="plans">
        {plans.map((p) => (
          <section
            className={`plan-card ${p.name === "Growth" ? "featured" : ""}`}
            key={p.name}
          >
            <div className="split-heading">
              <h2>{p.name}</h2>
              {p.name === "Growth" && (
                <span className="label orange">▪ Most picked</span>
              )}
            </div>
            <p>{p.description}</p>
            <div className="plan-price">
              <DotText
                text={`$${yearly === "Monthly" ? p.price : Math.round(p.price * 0.7)}`}
                height={33}
              />
              <span>a month</span>
            </div>
            <h3 className="label">Makes up to, any mix</h3>
            <div className="plan-quantity">
              <DotText text={p.statics} height={22} /> statics
            </div>
            <p className="or">or</p>
            <div className="plan-quantity">
              <DotText text={p.videos} height={22} /> 5-second generated videos
            </div>
            <p>{p.credits} credits a month</p>
            <p className="plan-fuel">• Relay&apos;s fuel: {p.fuel}</p>
            <Button
              className={p.name === "Growth" ? "dark" : ""}
              onClick={() => setCheckout(p.name)}
            >
              Choose {p.name}
            </Button>
          </section>
        ))}
      </div>
      <section className="plan-card enterprise">
        <div>
          <h2>Enterprise</h2>
          <p>
            Every Pro feature, sized to your volume. Pick your size in $50
            steps.
          </p>
          <div className="plan-price">
            <DotText text={`$${size}`} height={32} />
            <span>a month</span>
          </div>
        </div>
        <div>
          <div className="inline">
            <Button disabled={size <= 999} onClick={() => setSize(size - 50)}>
              −
            </Button>
            <input
              type="range"
              min="999"
              max="4999"
              step="50"
              aria-label="Enterprise monthly price"
              value={size}
              onChange={(e) => setSize(Number(e.target.value))}
            />
            <Button onClick={() => setSize(Math.min(4999, size + 50))}>
              +
            </Button>
          </div>
          <p>
            Drag to pick your size, or use −$50 and +$50. Each $50 adds 2,000
            credits.
          </p>
          <strong>
            {(40000 + ((size - 999) / 50) * 2000).toLocaleString()} credits a
            month
          </strong>
          <Button onClick={() => setCheckout("Enterprise")}>
            Choose Enterprise at ${size} a month
          </Button>
        </div>
      </section>
      <p className="muted small">Prices in USD. Tax is added at checkout.</p>
      <Button onClick={() => setFeatures(!features)}>
        See {features ? "fewer" : "all"} plan features{" "}
        <span className="tag">14</span>
      </Button>
      {features && (
        <div className="surface section-space">
          <table>
            <thead>
              <tr>
                <th>Feature</th>
                <th>Starter</th>
                <th>Growth</th>
                <th>Pro</th>
              </tr>
            </thead>
            <tbody>
              {[
                "AI Studio",
                "Campaign planning",
                "Content formats",
                "Brand profile",
                "Content Library",
                "Auto-publish",
                "Competitor ads",
                "Trending posts",
                "Analytics",
                "Multiple workspaces",
                "Team members",
                "API access",
                "10 GB storage",
                "Support",
              ].map((f, i) => (
                <tr key={f}>
                  <td>{f}</td>
                  <td>{i < 8 || i > 11 ? "Included" : "—"}</td>
                  <td>Included</td>
                  <td>Included</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <section className="surface section-space">
        <h2>Your spend</h2>
        <div className="two-columns">
          <div>
            <span className="label">Credits</span>
            <h2>
              <DotText text="610" height={35} /> credits
            </h2>
            <p>Shared by your 2 workspaces</p>
            <p>Up to 122 statics or 7 videos.</p>
            <p>Every card shows its price before anything is spent.</p>
            <InfoRow
              title="Plan credits"
              description="No plan is adding them now."
            >
              <strong>510</strong>
            </InfoRow>
            <InfoRow
              title="Extra credits"
              description="Never expire. Used after your plan credits."
            >
              <strong>100</strong>
            </InfoRow>
          </div>
          <div>
            <h3>
              Relay&apos;s fuel used <span className="muted">0%</span>
            </h3>
            <progress max="100" value="0" />
            <p>Plan ended. Chats and planning use it; posts use credits.</p>
            <h3>
              Storage <span className="muted">0 MB of 500 MB</span>
            </h3>
            <progress max="500" value="0" />
            <p>Every plan includes 10 GB.</p>
            <Button
              onClick={() =>
                document
                  .querySelector(".plans")
                  ?.scrollIntoView({ behavior: "smooth" })
              }
            >
              Pick a plan for 10 GB
            </Button>
          </div>
        </div>
        <h3 className="label">Recent credits</h3>
        {[
          ["Credits added", "9 Sept", "100"],
          ["Plan credits added", "19 Aug", "500"],
          ["Plan credits added", "18 Aug", "10"],
        ].map(([name, date, credits]) => (
          <InfoRow title={name} description={date} key={date}>
            <span>{credits} credits</span>
          </InfoRow>
        ))}
      </section>
      <div className="inline">
        <Button onClick={() => setCheckout("Manage billing")}>
          Manage billing
        </Button>
        <Button onClick={() => setCheckout("Invoices")}>View invoices</Button>
      </div>
      <section className="surface section-space">
        <h2 className="label">Before you go</h2>
        <p>Not upgrading? Please tell us why</p>
        <div className="pills">
          {[
            "Don't need marketing right now",
            "Was just curious",
            "Not enough time to evaluate",
            "Videos didn't perform well",
            "Didn't want to post those types of content",
            "Didn't understand how to use the product",
            "Too expensive for me",
            "Other",
          ].map((text) => (
            <button
              className={`button ${feedback === text ? "tool-selected" : ""}`}
              type="button"
              key={text}
              onClick={() => {
                setFeedback(text);
                notify("Feedback saved locally. Nothing sent.");
              }}
            >
              {text}
            </button>
          ))}
        </div>
      </section>
      {checkout && (
        <Modal
          title={
            checkout === "Invoices"
              ? "Invoices"
              : checkout === "Manage billing"
                ? "Manage billing"
                : `Choose ${checkout}`
          }
          onClose={() => setCheckout("")}
        >
          <p>
            {checkout === "Invoices"
              ? "Invoices are available through the live Slowlane billing portal."
              : "Payments and subscriptions are not connected in this local replica. Your source account plan has not changed."}
          </p>
          <Button className="dark" onClick={() => setCheckout("")}>
            Done
          </Button>
        </Modal>
      )}
    </>
  );
}
