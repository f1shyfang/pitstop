"use client";
import Link from "next/link";
import { useState } from "react";
import {
  IdentityAccount,
  IdentityActivity,
  IdentityLanguage,
  IdentityMembers,
  IdentityNotifications,
  IdentityProfilePreferences,
  IdentityWorkspaces,
} from "@/modules/identity/client/settings";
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
function PostChoices() {
  const [prefs, setPrefs] = useStored<Record<string, string>>("postChoices", {
    people: "Anyone",
    name: "Sometimes",
    influencers: "Sometimes",
    captions: "Classic",
  });
  const [styles, setStyles] = useStored<string[]>("textStyles", []);
  const select = (key: string, value: string) =>
    setPrefs({ ...prefs, [key]: value });
  return (
    <>
      <p>Changes save on their own. Only new posts change.</p>
      <section className="surface section-space">
        <h2 className="label">Who and what your posts show</h2>
        {[
          [
            "Who appears",
            "The people in hook clips, remixes, studio videos and your influencers.",
            "people",
            ["Anyone", "Women only", "Men only"],
          ],
          [
            "Name your business",
            'Whether captions and scripts say "harbourhack". Sometimes means about half your posts.',
            "name",
            ["Never", "Sometimes", "Always"],
          ],
          [
            "Your influencers",
            "How often your influencers from Studio show up. Never keeps them out.",
            "influencers",
            ["Never", "Sometimes", "Often"],
          ],
        ].map(([title, desc, key, items]) => (
          <InfoRow
            key={String(key)}
            title={String(title)}
            description={String(desc)}
          >
            <Pills
              items={items as string[]}
              value={prefs[String(key)]}
              onChange={(v) => select(String(key), v)}
            />
          </InfoRow>
        ))}
      </section>
      <section className="surface section-space">
        <h2 className="label">Text on your posts</h2>
        <h2>Spoken captions</h2>
        <p>
          The words Relay puts on a video as they are spoken. Used on every new
          video with a voice.
        </p>
        <div className="caption-choices">
          {["Classic", "Outline", "Yellow Pop", "Headline", "Off"].map(
            (style) => (
              <button
                type="button"
                className={prefs.captions === style ? "selected" : ""}
                onClick={() => select("captions", style)}
                key={style}
                aria-pressed={prefs.captions === style}
              >
                <span
                  className={`caption-preview ${style.toLowerCase().replace(" ", "-")}`}
                >
                  {style === "Off" ? "Off" : "Your words here"}
                </span>
                <strong>{style}</strong>
                <small>
                  {style === "Classic"
                    ? "White on a dark box"
                    : style === "Outline"
                      ? "White, black edge"
                      : style === "Yellow Pop"
                        ? "Yellow, black edge"
                        : style === "Headline"
                          ? "Tall bold letters"
                          : "No words"}
                </small>
              </button>
            ),
          )}
        </div>
        <h3>Post text style</h3>
        <p>
          The text on slideshows, wall of text and hook videos. Relay mixes the
          styles you tick. With none ticked, each format keeps its own.
        </p>
        <div className="pills">
          {[
            "TikTok classic",
            "Bold impact",
            "Snapchat",
            "White box",
            "Yellow pop",
            "Clean karaoke",
            "Script playful",
          ].map((s) => (
            <button
              className={`button pill ${styles.includes(s) ? "dark" : ""}`}
              type="button"
              aria-pressed={styles.includes(s)}
              key={s}
              onClick={() =>
                setStyles(
                  styles.includes(s)
                    ? styles.filter((v) => v !== s)
                    : [...styles, s],
                )
              }
            >
              {s}
            </button>
          ))}
        </div>
      </section>
      <p className="muted">
        These are your workspace defaults. Every new post follows them where the
        format fits. Posts already made keep how they were made.
      </p>
    </>
  );
}
function PostLabels() {
  const [ai, setAi] = useStored("aiLabels", false);
  const [ads, setAds] = useStored("adLabels", false);
  return (
    <section className="surface">
      <h2 className="label">Post labels</h2>
      <p>Labels the platform shows on your post. Every label starts off.</p>
      <InfoRow
        title="TikTok"
        description="Made with AI label. Always on for realistic AI people formats."
      >
        <span>{ai ? "On" : "Off"}</span>
        <Toggle label="TikTok made with AI label" value={ai} onChange={setAi} />
      </InfoRow>
      <InfoRow title="Instagram" description="Instagram adds this itself">
        <span className="tag">Not sent by Slowlane yet</span>
      </InfoRow>
      <InfoRow title="YouTube" description="Saved for when we send it">
        <span className="tag">Not offered</span>
      </InfoRow>
      <InfoRow
        title="Warmed accounts"
        description="Follows TikTok. Marks each warmed post as an ad."
      >
        <span>{ads ? "On" : "Off"}</span>
        <Toggle
          label="Warmed accounts disclose as ads"
          value={ads}
          onChange={setAds}
        />
      </InfoRow>
      <p>
        Relay never turns a label on. Defaults apply to new posts, and a
        campaign post can differ on its campaign&apos;s page.
      </p>
    </section>
  );
}
function Agent() {
  const [enabled, setEnabled] = useStored<Record<string, boolean>>(
    "autopublish",
    {},
  );
  const [limits, setLimits] = useStored<Record<string, string>>(
    "dailyLimits",
    {},
  );
  return (
    <section className="surface">
      <p>
        Turn a place on and Relay posts work you approved there without asking
        again, up to a daily limit you set. Off, Relay asks before every post.
      </p>
      {[
        "TikTok (direct)",
        "TikTok (inbox)",
        "Instagram",
        "YouTube",
        "Warmed TikTok",
        "Warmed Instagram",
        "LinkedIn",
      ].map((name, i) => (
        <InfoRow
          key={name}
          title={name}
          description={
            i === 0
              ? "Posts straight to your TikTok account."
              : i === 1
                ? "Sends the video to your TikTok inbox, and you post it from the app."
                : "Asks first. Connect an account to turn this on."
          }
        >
          {i < 2 ? (
            <>
              <span>
                {enabled[name] ? "Posts approved work" : "Asks first"}
              </span>
              {enabled[name] && (
                <label>
                  Daily limit
                  <input
                    type="number"
                    min="1"
                    max="10"
                    value={limits[name] || "1"}
                    onChange={(e) =>
                      setLimits({ ...limits, [name]: e.target.value })
                    }
                  />
                </label>
              )}
              <Toggle
                label={`Turn on ${name}`}
                value={!!enabled[name]}
                onChange={(v) => setEnabled({ ...enabled, [name]: v })}
              />
            </>
          ) : (
            <Button
              href={
                name.startsWith("Warmed")
                  ? "/settings/warmed-accounts"
                  : "/settings/integrations"
              }
            >
              Connect an account
            </Button>
          )}
        </InfoRow>
      ))}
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
