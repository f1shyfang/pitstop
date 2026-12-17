"use client";
import { useCallback, useState } from "react";
import { useWorkspace as useIdentityWorkspace } from "@/components/providers/workspace-provider";
import { useWorkspace } from "@/modules/creative/client/workspace-client";
import {
  AudienceClient,
  type AudienceEditState,
  RadarClient,
} from "@/modules/intelligence/presentation/client";
import { ManualEvidenceClient } from "@/modules/intelligence/presentation/manual-evidence";
import { ManualExpiryScope } from "@/modules/intelligence/presentation/manual-expiry";
import { ManualInsightsClient } from "@/modules/intelligence/presentation/manual-insights";
import { PublicSourceResearchClient } from "@/modules/intelligence/presentation/public-source-research";
import { AnalyticsDashboard } from "@/modules/performance/client/AnalyticsDashboard";
import { AttributionConsent } from "@/modules/performance/client/AttributionConsent";
import { MetricsSources } from "@/modules/performance/client/MetricsSources";
import { Competitors } from "./brand";
import { SupportPanel } from "./support-panel";
import { Button, Empty, Icon, Modal, PageHeader } from "./ui";
export function Extras({
  path,
  notify,
}: {
  path: string;
  notify: (s: string) => void;
}) {
  const [redactedEvidence, setRedactedEvidence] = useState<{
    scope: string;
    id: string;
  } | null>(null);
  const [pendingEvidenceScope, setPendingEvidenceScope] = useState<
    string | null
  >(null);
  const [evidenceGeneration, setEvidenceGeneration] = useState(0);
  const [sourceInvalidation, setSourceInvalidation] = useState(0);
  const [findingsGeneration, setFindingsGeneration] = useState(0);
  const [modal, setModal] = useState(false);
  const [competitorEditing, setCompetitorEditing] = useState(false);
  const [audiencesScope, setAudiencesScope] = useState<string | null>(null);
  const [audienceEditing, setAudienceEditing] = useState<{
    scope: string;
    state: AudienceEditState;
  } | null>(null);
  const [audienceCloseReview, setAudienceCloseReview] = useState<string | null>(
    null,
  );
  const [audienceCloseWait, setAudienceCloseWait] = useState<string | null>(
    null,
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
  const audienceStateChanged = useCallback(
    (state: AudienceEditState) => {
      setAudienceEditing({ scope: audienceScope, state });
      if (!state.busy) setAudienceCloseWait(null);
      if (!state.dirty && !state.pending) setAudienceCloseReview(null);
    },
    [audienceScope],
  );
  const closeAudiences = () => {
    const state =
      audienceEditing?.scope === audienceScope ? audienceEditing.state : null;
    if (state?.busy) {
      setAudienceCloseWait(audienceScope);
      return;
    }
    if (state?.dirty || state?.pending) {
      setAudienceCloseReview(audienceScope);
      return;
    }
    setAudiencesScope(null);
    setAudienceCloseReview(null);
    setAudienceCloseWait(null);
  };
  const isWorkspaceOwner =
    workspace.status === "ready" &&
    identity.selectedWorkspace?.role === "owner";
  if (path === "/radar")
    return (
      <>
        <PageHeader
          title="Radar"
          description="Competitors, public sources and customer insights"
        >
          <Button onClick={() => setModal(true)}>Your competitors</Button>
          {isWorkspaceOwner && (
            <Button onClick={() => setModal(true)}>
              <Icon name="plus" size={18} /> Add competitor
            </Button>
          )}
          {isWorkspaceOwner && (
            <Button onClick={() => setAudiencesScope(audienceScope)}>
              Research audiences
            </Button>
          )}
        </PageHeader>
        <RadarClient notify={notify} />
        <PublicSourceResearchClient
          evidenceGeneration={evidenceGeneration + sourceInvalidation}
          onFindings={() => setFindingsGeneration((value) => value + 1)}
          evidencePending={pendingEvidenceScope === audienceScope}
        />
        <ManualExpiryScope key={audienceScope}>
          <ManualEvidenceClient
            invalidation={sourceInvalidation}
            onChanged={(id) => {
              setEvidenceGeneration((value) => value + 1);
              setRedactedEvidence(id ? { scope: audienceScope, id } : null);
            }}
            onPendingChange={(pending) =>
              setPendingEvidenceScope(pending ? audienceScope : null)
            }
          />
          <ManualInsightsClient
            onRedacted={() => setSourceInvalidation((value) => value + 1)}
            evidenceGeneration={evidenceGeneration + findingsGeneration}
            evidencePending={pendingEvidenceScope === audienceScope}
            redactedEvidenceId={
              redactedEvidence?.scope === audienceScope
                ? redactedEvidence.id
                : undefined
            }
          />
        </ManualExpiryScope>
        {modal && (
          <Modal
            title="Your competitors"
            drawer
            onClose={() => {
              if (!competitorEditing) setModal(false);
            }}
          >
            <Competitors
              notify={notify}
              onEditingChange={setCompetitorEditing}
            />
          </Modal>
        )}
        {isWorkspaceOwner && audiencesScope === audienceScope && (
          <Modal title="Research audiences" drawer onClose={closeAudiences}>
            {audienceCloseWait === audienceScope && (
              <p role="status">Wait for the audience save before closing.</p>
            )}
            {audienceCloseReview === audienceScope && (
              <section aria-label="Review audience dismissal">
                <p>Closing discards staged audience edits.</p>
                {audienceEditing?.scope === audienceScope &&
                  audienceEditing.state.pending && (
                    <p>
                      The earlier save may still finish. Closing retires its
                      exact retry on this page.
                    </p>
                  )}
                <Button
                  disabled={
                    audienceEditing?.scope === audienceScope &&
                    audienceEditing.state.busy
                  }
                  onClick={() => {
                    if (
                      audienceEditing?.scope === audienceScope &&
                      audienceEditing.state.busy
                    )
                      return;
                    setAudiencesScope(null);
                    setAudienceCloseReview(null);
                    setAudienceCloseWait(null);
                  }}
                >
                  Close and discard audience edits
                </Button>
                <Button onClick={() => setAudienceCloseReview(null)}>
                  Keep editing audiences
                </Button>
              </section>
            )}
            <AudienceClient
              key={audienceScope}
              notify={notify}
              onStateChange={audienceStateChanged}
            />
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
        <AttributionConsent />
        <MetricsSources />
        <AnalyticsDashboard />
      </div>
    );
  if (path === "/refer")
    return (
      <div className="narrow-page">
        <PageHeader title="Refer" />
        <section className="surface">
          <h2>Referrals are deferred during the pilot</h2>
          <p>
            Referral links, payments, and commissions are not part of the pilot.
          </p>
        </section>
      </div>
    );
  if (path === "/support") return <SupportPanel notify={notify} />;
  return (
    <Empty
      title="Page not found"
      description="Choose a section in the sidebar to continue."
    >
      <Button href="/home">Back to Home</Button>
    </Empty>
  );
}
