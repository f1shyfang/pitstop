"use client";
import { useState } from "react";
import { useWorkspace as useIdentityWorkspace } from "@/components/providers/workspace-provider";
import { useWorkspace } from "@/modules/creative/client/workspace-client";
import {
  AudienceClient,
  RadarClient,
} from "@/modules/intelligence/presentation/client";
import { AnalyticsDashboard } from "@/modules/performance/client/AnalyticsDashboard";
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
  const [audiencesScope, setAudiencesScope] = useState<string | null>(null);
  const [tab, setTab] = useState("Feedback");
  const [kind, setKind] = useState("Bug");
  const [feedback, setFeedback] = useState("");
  const [drafts, setDrafts] = useStored<{ kind: string; text: string }[]>(
    "feedbackDrafts",
    [],
  );
  const workspace = useWorkspace();
  const identity = useIdentityWorkspace();
  const audienceScope = JSON.stringify([
    workspace.status,
    workspace.actorId ?? null,
    workspace.id ?? null,
    workspace.generation,
    identity.selectedWorkspace?.role ?? null,
  ]);
  const canManageAudiences =
    workspace.status === "ready" &&
    identity.selectedWorkspace?.role === "owner";
  if (path === "/radar")
    return (
      <>
        <PageHeader
          title="Radar"
          description="Public competitor observations from the Meta Ad Library"
        >
          <Button onClick={() => setModal(true)}>Your competitors</Button>
          <Button onClick={() => setModal(true)}>
            <Icon name="plus" size={18} /> Add competitor
          </Button>
          {canManageAudiences && (
            <Button onClick={() => setAudiencesScope(audienceScope)}>
              Research audiences
            </Button>
          )}
        </PageHeader>
        <RadarClient notify={notify} />
        {modal && (
          <Modal
            title="Your competitors"
            drawer
            onClose={() => setModal(false)}
          >
            <Competitors notify={notify} />
          </Modal>
        )}
        {canManageAudiences && audiencesScope === audienceScope && (
          <Modal
            title="Research audiences"
            drawer
            onClose={() => setAudiencesScope(null)}
          >
            <AudienceClient key={audienceScope} notify={notify} />
          </Modal>
        )}
      </>
    );
  if (path === "/analytics")
    return (
      <div className="narrow-page">
        <PageHeader
          title="Analytics"
          description="Verified performance observations, coverage and source availability."
        />
        <AnalyticsDashboard />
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
