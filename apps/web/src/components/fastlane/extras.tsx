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
          <h2>Referral program unavailable</h2>
          <p>
            Referral attribution and commission totals are shown only after an
            approved referral provider and verified billing authority are
            connected.
          </p>
          <p className="muted">
            No referral link, customer count, payout, or commission balance is
            available for this workspace.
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
