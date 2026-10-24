"use client";
import Link from "next/link";
import { useState } from "react";
import { audiences } from "./data";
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
  useStored,
} from "./ui";

const ids = [
  "gn82ygr10n8k85bbnbfn3z51w58gw2c5",
  "gn8cgvd0h3fxqkw38cxekr5rb18gxwyz",
  "gn81vbjpsabqstfhwaj5e89crx8gxzcd",
  "gn8ewzxvyppyvkbmsf6thy945s8gxdwh",
];
export function Strategy({
  path,
  notify,
}: {
  path: string;
  notify: (s: string) => void;
}) {
  const [goal, setGoal] = useStored("goal", "Get more leads for harbourhack");
  const [modal, setModal] = useState("");
  const [draft, setDraft] = useState(goal);
  const [avatars, setAvatars] = useStored("audiences", audiences);
  if (path.endsWith("/plan"))
    return (
      <Planner
        key={path}
        audience={
          avatars[
            ids.includes(path.split("/")[2])
              ? ids.indexOf(path.split("/")[2])
              : Number(path.split("/")[2].replace("avatar-", ""))
          ] || avatars[0]
        }
        notify={notify}
      />
    );
  return (
    <>
      <PageHeader title="Strategy" />
      {path === "/strategy" && (
        <>
          <div className="goal-summary">
            <span>Goal</span> {goal}{" "}
            <Button
              className="compact"
              onClick={() => {
                setDraft(goal);
                setModal("goal");
              }}
            >
              Change
            </Button>
          </div>
          <Button
            className="compact avatar-count"
            onClick={() => setModal("avatars")}
          >
            {avatars.length} avatars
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
          <h2>Plan your first campaign</h2>
          <p>
            Pick who it should reach. Senna drafts the posts and you approve
            them before anything goes out.
          </p>
          <div className="audience-list">
            {avatars.map((a, i) => (
              <Link href={`/strategy/${ids[i] || `avatar-${i}`}/plan`} key={a}>
                <strong>{a}</strong>
                <Icon name="chevron" size={18} />
              </Link>
            ))}
          </div>
        </section>
      )}
      {modal === "goal" && (
        <Modal title="Your goal" drawer onClose={() => setModal("")}>
          <p>What should Senna work towards for your business?</p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setGoal(draft);
              setModal("");
              notify("Goal saved locally");
            }}
          >
            <label>
              Goal
              <textarea
                rows={3}
                value={draft}
                required
                onChange={(e) => setDraft(e.target.value)}
              />
            </label>
            <div className="goal-options">
              {[
                "Get more leads for harbourhack",
                "Get more sales for harbourhack",
                "Grow awareness of harbourhack",
              ].map((g) => (
                <button
                  className={draft === g ? "selected" : ""}
                  key={g}
                  type="button"
                  onClick={() => setDraft(g)}
                >
                  {g}
                </button>
              ))}
            </div>
            <Button type="submit" className="dark">
              Save goal
            </Button>
          </form>
        </Modal>
      )}
      {modal === "avatars" && (
        <Modal title="Your avatars" drawer onClose={() => setModal("")}>
          <p>The people your campaigns reach.</p>
          {avatars.map((a, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: Fixed avatar slots retain focus while their editable names change.
            <div className="info-row" key={i}>
              <input
                value={a}
                aria-label={`Avatar ${i + 1}`}
                onChange={(e) =>
                  setAvatars(
                    avatars.map((item, n) => (n === i ? e.target.value : item)),
                  )
                }
              />
              <button
                className="icon-button"
                type="button"
                aria-label={`Remove ${a}`}
                onClick={() => setAvatars(avatars.filter((_, n) => n !== i))}
              >
                <Icon name="close" />
              </button>
            </div>
          ))}
          <Button onClick={() => setAvatars([...avatars, "New avatar"])}>
            Add avatar
          </Button>
          <div className="modal-actions">
            <Button
              className="dark"
              onClick={() => {
                setModal("");
                notify("Avatars saved locally");
              }}
            >
              Done
            </Button>
          </div>
        </Modal>
      )}
    </>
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
  audience,
  notify,
}: {
  audience: string;
  notify: (s: string) => void;
}) {
  const [step, setStep] = useState(1);
  const [selected, setSelected] = useStored<string[]>(`angles:${audience}`, []);
  const [write, setWrite] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [channel, setChannel] = useState("Organic posts");
  const [pace, setPace] = useState("1 post a day");
  const [format, setFormat] = useState("A mix");
  const [captions, setCaptions] = useState(true);
  const [saved, setSaved] = useStored<Record<string, unknown>[]>(
    "campaignDrafts",
    [],
  );
  return (
    <>
      <PageHeader title="Plan a campaign" />
      <p className="muted">
        <Link href="/strategy">Strategy</Link> › {audience}
      </p>
      <div className="planner-layout">
        <section className="surface planner-step">
          <h2 className="label">
            {
              [
                "Angles",
                "Where it runs",
                "Accounts",
                "Format and pace",
                "Review",
              ][step - 1]
            }{" "}
            · {step} of 5
          </h2>
          {step === 1 ? (
            <>
              <h2>Which angles does this campaign push?</h2>
              <p>
                Pick at least 5. {Math.max(0, 5 - selected.length)} more to go,
                or add new ones below.
              </p>
              {!selected.length && !write && (
                <>
                  <h3>This avatar has no angles yet</h3>
                  <p>
                    Senna can suggest 5 from your business and what {audience}{" "}
                    care about. Edit or remove any of them before you confirm.
                  </p>
                  <Button
                    onClick={() =>
                      notify(
                        "A restored plan is required for Senna to suggest angles",
                      )
                    }
                  >
                    Suggest 5 angles
                  </Button>
                </>
              )}
              {selected.map((a, i) => (
                <div className="info-row" key={a}>
                  <span>{a}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${a}`}
                    className="icon-button"
                    onClick={() =>
                      setSelected(selected.filter((_, n) => n !== i))
                    }
                  >
                    <Icon name="close" size={16} />
                  </button>
                </div>
              ))}
              {write ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    setSelected([...selected, name]);
                    setName("");
                    setDescription("");
                    setWrite(false);
                  }}
                >
                  <label>
                    Angle name
                    <input
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </label>
                  <label>
                    What it says
                    <textarea
                      rows={3}
                      placeholder="What it says, in a sentence or two"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                    />
                  </label>
                  <div className="inline">
                    <Button type="submit" disabled={!name.trim()}>
                      Add angle
                    </Button>
                    <Button onClick={() => setWrite(false)}>Cancel</Button>
                  </div>
                </form>
              ) : (
                <Button onClick={() => setWrite(true)}>Write my own</Button>
              )}
            </>
          ) : step === 2 ? (
            <>
              <h2>Where should this campaign run?</h2>
              <p>Choose how this campaign reaches your audience.</p>
              <Pills
                items={["Organic posts", "Paid ads", "Both"]}
                value={channel}
                onChange={setChannel}
              />
            </>
          ) : step === 3 ? (
            <>
              <h2>Choose your accounts</h2>
              <label className="checkbox-row">
                <input type="checkbox" defaultChecked />
                TikTok · @harbourhack
              </label>
              <Button href="/settings/integrations">
                Connect another account
              </Button>
            </>
          ) : step === 4 ? (
            <>
              <h2>Choose your format and pace</h2>
              <p className="control-label">Format</p>
              <Pills
                items={["A mix", "Video", "Slideshow"]}
                value={format}
                onChange={setFormat}
              />
              <p className="control-label">Posting pace</p>
              <Pills
                items={["1 post a day", "2 posts a day", "3 posts a week"]}
                value={pace}
                onChange={setPace}
              />
              <div className="info-row">
                Spoken captions
                <Toggle
                  label="Spoken captions"
                  value={captions}
                  onChange={setCaptions}
                />
              </div>
            </>
          ) : (
            <>
              <h2>Review your campaign</h2>
              <dl>
                <dt>Audience</dt>
                <dd>{audience}</dd>
                <dt>Angles</dt>
                <dd>{selected.join(", ")}</dd>
                <dt>Where</dt>
                <dd>{channel}</dd>
                <dt>Format</dt>
                <dd>{format}</dd>
                <dt>Pace</dt>
                <dd>{pace}</dd>
              </dl>
              <Notice />
              <Button
                onClick={() => {
                  setSaved([
                    ...saved,
                    { audience, angles: selected, channel, format, pace },
                  ]);
                  notify("Campaign draft saved locally");
                }}
              >
                Save draft
              </Button>
            </>
          )}
          <div className="modal-actions">
            <Button disabled={step === 1} onClick={() => setStep(step - 1)}>
              Back
            </Button>
            <Button
              className="dark"
              disabled={(step === 1 && selected.length < 5) || step === 5}
              onClick={() => setStep(step + 1)}
            >
              Confirm
            </Button>
          </div>
        </section>
        <aside className="planner-progress">
          {[
            "Angles",
            "Where it runs",
            "Accounts",
            "Format and pace",
            "Review",
          ].map((s, i) => (
            <div className={step === i + 1 ? "active" : ""} key={s}>
              <span>{i + 1}</span>
              {s}
            </div>
          ))}
        </aside>
      </div>
    </>
  );
}
