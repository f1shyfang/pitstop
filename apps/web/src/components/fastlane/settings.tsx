"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  idempotencyKey,
  usePlanningFetch,
  usePlanningWorkspace,
} from "@/modules/planning/client/api";
import { InfoRow, ThemeSwitch } from "./app";
import { angles, audiences, initialPosts, settingsGroups } from "./data";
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
  workspace: string;
  setWorkspace: (s: string) => void;
  notify: (s: string) => void;
};
export function Settings(props: Props) {
  const { path, dark, setDark, workspace, setWorkspace, notify } = props;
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
        <Workspaces
          workspace={workspace}
          setWorkspace={setWorkspace}
          notify={notify}
        />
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
  const [language, setLanguage] = useStored("language", "English");
  return (
    <section className="surface">
      <h2 className="label">Language</h2>
      <p>The language Relay writes your posts in.</p>
      <label className="sr-only" htmlFor="language">
        Language
      </label>
      <select
        id="language"
        value={language}
        onChange={(e) => setLanguage(e.target.value)}
      >
        {[
          "English",
          "Arabic",
          "Chinese",
          "Dutch",
          "French",
          "German",
          "Hindi",
          "Indonesian",
          "Italian",
          "Japanese",
          "Korean",
          "Portuguese",
          "Spanish",
          "Thai",
          "Turkish",
          "Vietnamese",
        ].map((l) => (
          <option key={l}>{l}</option>
        ))}
      </select>
      <p className="muted">Relay writes the next piece in the new language.</p>
    </section>
  );
}
function Notifications() {
  const [prefs, setPrefs] = useStored<Record<string, boolean>>(
    "notifications",
    {
      "All notification email": true,
      "Failed posts": true,
      "Disclosure review": true,
      "Content ready to review": true,
      "Daily digest": true,
      "Urgent decisions": true,
      "Unfinished work": false,
      "Usage cap": false,
      "Social accounts": true,
      "Browser notifications on this device": false,
    },
  );
  const groups = [
    {
      title: "This workspace",
      text: "For everyone in harbourhack",
      items: [
        [
          "All notification email",
          "Every email below can send, for everyone in this workspace. Account and billing emails always arrive.",
        ],
        [
          "Failed posts",
          "One email a day to the workspace owner when posts fail to go out.",
        ],
        [
          "Disclosure review",
          "One email a day to the workspace owner when live warmed-account posts need their ad and AI labels checked.",
        ],
      ],
    },
    {
      title: "Your notifications",
      text: "Just for you. Browser notifications follow these too.",
      items: [
        [
          "Content ready to review",
          "An email when a campaign is made and waiting on your review, or a video remix you started finishes while you're away.",
        ],
        ["Daily digest", "One email a day while decisions are waiting."],
        ["Urgent decisions", "An email when a decision is about to expire."],
        ["Unfinished work", "You see it only in the thread."],
        ["Usage cap", "The cap shows only in Settings."],
        [
          "Social accounts",
          "An email when a social account needs reconnecting.",
        ],
      ],
    },
    {
      title: "This device",
      text: "",
      items: [
        [
          "Browser notifications on this device",
          "Nothing shows outside the app.",
        ],
      ],
    },
  ];
  return (
    <>
      {groups.map((group) => (
        <section className="settings-section" key={group.title}>
          <h2 className="label">{group.title}</h2>
          <p>{group.text}</p>
          <div className="surface field-list">
            {group.items.map(([name, desc]) => (
              <InfoRow
                key={name}
                title={name}
                description={`${prefs[name] ? "On" : "Off"}. ${desc}`}
              >
                <Toggle
                  label={name}
                  value={prefs[name]}
                  onChange={(v) => setPrefs({ ...prefs, [name]: v })}
                />
              </InfoRow>
            ))}
          </div>
        </section>
      ))}
    </>
  );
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

function Account({ notify }: { notify: (s: string) => void }) {
  const [name, setName] = useStored("profileName", "Michael");
  const [timezone, setTimezone] = useStored(
    "timezone",
    "Eastern Australia (Sydney)",
  );
  const [region, setRegion] = useStored("region", "Australia");
  const [attribution, setAttribution] = useStored("attribution", true);
  const [modal, setModal] = useState("");
  return (
    <>
      <section className="surface section-space">
        <h2 className="label">Profile</h2>
        <label>
          Name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => notify("Name saved locally")}
          />
        </label>
        <InfoRow title="Email" description="michaelf873@icloud.com">
          <Button onClick={() => setModal("Change email")}>Change email</Button>
        </InfoRow>
        <label className="button">
          Change photo
          <input
            hidden
            type="file"
            accept="image/*"
            onChange={() => notify("Profile photo selected locally")}
          />
        </label>
      </section>
      <section className="surface section-space">
        <h2 className="label">Signing in</h2>
        <InfoRow title="Password" description="Set">
          <Button onClick={() => setModal("Change password")}>
            Change password
          </Button>
        </InfoRow>
        <InfoRow title="This browser" description="Signed in since 24 Oct">
          <Button onClick={() => setModal("Sign out")}>Sign out</Button>
        </InfoRow>
      </section>
      <section className="surface section-space">
        <h2 className="label">Preferences</h2>
        <p>The timezone you work in and the country your business is in.</p>
        <label>
          Timezone
          <select
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
          >
            {[
              "Eastern Australia (Sydney)",
              "Western Australia (Perth)",
              "New Zealand (Auckland)",
              "United Kingdom (London)",
              "US Eastern (New York)",
              "US Pacific (Los Angeles)",
              "UTC",
            ].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
        <label>
          Region
          <select value={region} onChange={(e) => setRegion(e.target.value)}>
            {[
              "Australia",
              "New Zealand",
              "United Kingdom",
              "United States",
              "Canada",
              "Singapore",
              "India",
            ].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
      </section>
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
function Workspaces({
  workspace,
  setWorkspace,
  notify,
}: {
  workspace: string;
  setWorkspace: (s: string) => void;
  notify: (s: string) => void;
}) {
  const [names, setNames] = useStored("workspaces", [
    "CEUSUNSW",
    "harbourhack",
  ]);
  const [edit, setEdit] = useState(-1);
  const [draft, setDraft] = useState("");
  return (
    <section className="surface">
      <h2 className="label">Workspaces</h2>
      {names.map((n, i) => (
        <InfoRow key={n} title={n}>
          <Button
            disabled={workspace === n}
            onClick={() => {
              setWorkspace(n);
              notify(`Switched to ${n}`);
            }}
          >
            {workspace === n ? "Current workspace" : "Switch"}
          </Button>
          <button
            type="button"
            className="icon-button"
            aria-label={`Actions for ${n}`}
            onClick={() => {
              setEdit(i);
              setDraft(n);
            }}
          >
            ···
          </button>
        </InfoRow>
      ))}
      <p>Your plan does not include another workspace.</p>
      {edit >= 0 && (
        <Modal title="Rename workspace" onClose={() => setEdit(-1)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (names[edit] === workspace) setWorkspace(draft);
              setNames(names.map((n, i) => (i === edit ? draft : n)));
              setEdit(-1);
              notify("Workspace renamed locally");
            }}
          >
            <label>
              Name
              <input
                required
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
            </label>
            <Button type="submit" className="dark">
              Save
            </Button>
          </form>
        </Modal>
      )}
    </section>
  );
}
function Members({ notify }: { notify: (s: string) => void }) {
  const [members, setMembers] = useStored<string[]>("members", []);
  const [email, setEmail] = useState("");
  return (
    <>
      <p>
        {members.length + 1} {members.length ? "people" : "person"}. You own
        this workspace.
      </p>
      <section className="surface section-space">
        <h2 className="label">People</h2>
        <InfoRow
          title="Michael"
          description="michaelf873@icloud.com · Since 26 Aug"
        >
          <span className="tag">Owner</span>
          <span className="tag">You</span>
        </InfoRow>
        {members.map((m) => (
          <InfoRow title={m} description="Local invitation draft" key={m}>
            <Button onClick={() => setMembers(members.filter((v) => v !== m))}>
              Remove
            </Button>
          </InfoRow>
        ))}
      </section>
      <section className="surface section-space">
        <h2 className="label">Add someone</h2>
        <p>
          If their Slowlane account can join now, you confirm and they are in.
          Anyone else gets an email link that works for 14 days.
        </p>
        <form
          className="inline"
          onSubmit={(e) => {
            e.preventDefault();
            if (!members.includes(email)) setMembers([...members, email]);
            setEmail("");
            notify("Invitation saved as a local draft. No email sent.");
          }}
        >
          <input
            type="email"
            required
            placeholder="name@company.com"
            aria-label="Email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <Button type="submit" disabled={!email} className="dark">
            Add or invite
          </Button>
        </form>
      </section>
      <section className="surface section-space">
        <h2 className="label">What members can do</h2>
        <div className="two-columns">
          <div>
            <h2>Members can</h2>
            <p>Anyone you add.</p>
            <ul>
              {[
                "Make and edit pieces",
                "Approve and reject cards",
                "Use the workspace credits",
                "Start threads with Relay",
                "Turn auto-publish on or off",
                "Change the language and preferences",
              ].map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>
          <div>
            <h2>Only you can</h2>
            <p>You own this workspace.</p>
            <ul>
              <li>Connect or disconnect accounts</li>
              <li>Change the plan or buy credits</li>
              <li>Add or remove people</li>
            </ul>
          </div>
        </div>
      </section>
    </>
  );
}
function Activity() {
  const [filter, setFilter] = useState("All");
  const [detail, setDetail] = useState("");
  const [count, setCount] = useState(12);
  const events = [
    "Goal set: Get leads: fill the pipeline.",
    ...angles.map((a) => `Added angle: ${a}`),
    ...audiences.map((a) => `Added avatar: ${a}`),
  ];
  return (
    <>
      <p>Everything that ran, forever.</p>
      <Pills
        items={[
          "All",
          "Relay",
          "You",
          "Autopilot",
          "Corrections",
          "Scheduled runs",
          "Strategy",
        ]}
        value={filter}
        onChange={setFilter}
      />
      {["All", "You", "Strategy"].includes(filter) ? (
        <>
          <h2 className="label section-space">Today</h2>
          <div className="surface field-list">
            {events.map((event) => (
              <button
                type="button"
                key={event}
                className="activity-row"
                onClick={() => setDetail(event)}
              >
                <div>
                  <strong>{event}</strong>
                  <p>Carried from classic at the move to v2.</p>
                </div>
                <small>You · 52 min ago</small>
                <span>Details ›</span>
              </button>
            ))}
          </div>
          <h2 className="label section-space">Earlier</h2>
          <div className="surface field-list">
            {initialPosts.slice(0, count).map((p) => (
              <Link className="activity-row" href="/studio/library" key={p.id}>
                <div>
                  <strong>{p.title}</strong>
                  <p>Saved a {p.format.toLowerCase()} · No credits used</p>
                </div>
                <small>1 month ago</small>
                <span>Post ›</span>
              </Link>
            ))}
          </div>
          {count < initialPosts.length && (
            <Button onClick={() => setCount(count + 12)}>Load more</Button>
          )}
        </>
      ) : (
        <Empty
          title="No activity yet"
          description={`No ${filter.toLowerCase()} activity to show.`}
        />
      )}{" "}
      {detail && (
        <Modal title="Activity details" onClose={() => setDetail("")}>
          <h3>{detail}</h3>
          <p>You · 24 Oct 2026</p>
          <p>Carried from classic at the move to v2.</p>
          <Button onClick={() => setDetail("")}>Done</Button>
        </Modal>
      )}
    </>
  );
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
