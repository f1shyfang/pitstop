"use client";
import { useState } from "react";
import { Competitors } from "./brand";
import { Button, Empty, Icon, Modal, PageHeader, Pills, useStored } from "./ui";
export function Extras({
  path,
  notify,
}: {
  path: string;
  notify: (s: string) => void;
}) {
  const [modal, setModal] = useState(false);
  const [tab, setTab] = useState("Feedback");
  const [kind, setKind] = useState("Bug");
  const [feedback, setFeedback] = useState("");
  const [drafts, setDrafts] = useStored<{ kind: string; text: string }[]>(
    "feedbackDrafts",
    [],
  );
  const [copied, setCopied] = useState(false);
  if (path === "/radar")
    return (
      <>
        <PageHeader
          title="Radar"
          description="What your competitors and brands in your space run on Meta"
        >
          <Button onClick={() => setModal(true)}>
            Your competitors <span className="muted">4</span>
          </Button>
          <Button onClick={() => setModal(true)}>
            <Icon name="plus" size={18} /> Add competitor
          </Button>
        </PageHeader>
        <Empty
          title="No competitor ads yet"
          description="No Meta ads to show from your competitors yet."
        />
        {modal && (
          <Modal
            title="Your competitors"
            drawer
            onClose={() => setModal(false)}
          >
            <Competitors notify={notify} />
          </Modal>
        )}
      </>
    );
  if (path === "/analytics")
    return (
      <div className="narrow-page">
        <PageHeader title="Analytics" />
        <section className="surface">
          <h2>Analytics is on Growth and Pro</h2>
          <p>
            See how every post does: views, likes and comments over time, split
            by platform, format, account, avatar and campaign. Your plan does
            not include it.
          </p>
          <Button className="dark" href="/settings/billing">
            See plans
          </Button>
        </section>
      </div>
    );
  if (path === "/refer")
    return (
      <div className="narrow-page">
        <PageHeader title="Refer" />
        <section className="surface">
          <p>Earn a share of every referral&apos;s first year.</p>
          <div className="inline">
            <input
              aria-label="Referral link"
              readOnly
              value="https://slowlane-zeta.vercel.app/?atp=michael"
            />
            <Button
              className="dark"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(
                    "https://slowlane-zeta.vercel.app/?atp=michael",
                  );
                  setCopied(true);
                  notify("Referral link copied");
                } catch {
                  notify("Select the link to copy it");
                }
              }}
            >
              {copied ? "Copied" : "Copy link"}
            </Button>
          </div>
        </section>
        <section className="form-panel section-space">
          <div className="split-heading">
            <h2>✓ Slowlane totals</h2>
            <span>All time</span>
          </div>
          <div className="referral-totals">
            {[
              ["Total referrals", "0", "No referrals yet"],
              ["Customers", "0", "No customers yet"],
              ["Pending commission", "No pending commission", ""],
            ].map(([title, value, text]) => (
              <div key={title}>
                <h3>{title}</h3>
                <strong>{value}</strong>
                {text && <p>{text}</p>}
              </div>
            ))}
          </div>
          <p className="referral-note">
            Slowlane totals above are authoritative. The embedded dashboard
            remains available for customer aliases, sales, payouts, coupons, and
            resources.
          </p>
        </section>
      </div>
    );
  if (path === "/support")
    return (
      <div className="narrow-page">
        <PageHeader title="Support" />
        <section className="surface">
          <h2>Talk to a human</h2>
          <p>Discord is fastest. Email lands in the same inbox.</p>
          <div className="inline">
            <Button className="dark" href="https://discord.gg/aaAQ9VzQ6j">
              Open Discord ↗
            </Button>
            <Button href="mailto:hello@usefastlane.ai">
              hello@usefastlane.ai
            </Button>
          </div>
        </section>
        <div className="section-space">
          <Pills
            items={["Feedback", "Changelog"]}
            value={tab}
            onChange={setTab}
          />
        </div>
        {tab === "Feedback" ? (
          <section className="surface section-space">
            <Pills
              items={["Bug", "Idea", "Question"]}
              value={kind}
              onChange={setKind}
            />
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setDrafts([...drafts, { kind, text: feedback }]);
                setFeedback("");
                notify("Feedback saved locally. No message sent.");
              }}
            >
              <label className="sr-only" htmlFor="feedback">
                Feedback
              </label>
              <textarea
                id="feedback"
                rows={7}
                placeholder={
                  kind === "Bug"
                    ? "What happened, and what did you expect?"
                    : kind === "Idea"
                      ? "What would make Slowlane better for you?"
                      : "What would you like to know?"
                }
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
              />
              <Button
                className="dark"
                type="submit"
                disabled={!feedback.trim()}
              >
                Send
              </Button>
            </form>
            {drafts.length > 0 && (
              <p className="muted">
                {drafts.length} feedback{" "}
                {drafts.length === 1 ? "draft" : "drafts"} saved on this device.
              </p>
            )}
          </section>
        ) : (
          <section className="surface section-space">
            <h2>Welcome to the new Slowlane</h2>
            <p className="muted">24 October 2026</p>
            <p>
              Home, Strategy, Studio, Radar and Brand bring your work together
              in one place.
            </p>
            <Button href="/home/welcome">Read what&apos;s new ›</Button>
          </section>
        )}
      </div>
    );
  return (
    <Empty
      title="Page not found"
      description="Choose a section in the sidebar to continue."
    >
      <Button href="/home">Back to Home</Button>
    </Empty>
  );
}
