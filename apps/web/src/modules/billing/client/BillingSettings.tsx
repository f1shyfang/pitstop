"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { Button, DotText, Pills } from "@/components/fastlane/ui";

export type BillingSummary = {
  plan: { name: string; status: string } | null;
  credits: { available: string; reserved: string } | null;
  capabilities: Array<{
    capability: string;
    decision: "allowed" | "denied" | "unavailable";
    reason: string;
  }>;
  asOf: string;
};
export type BillingApiRequest = <T>(
  path: string,
  init?: RequestInit,
) => Promise<T>;
export type BillingOffer = {
  key: string;
  name: string;
  description: string;
  amountMinor: string;
  currency: string;
  interval: "month" | "year";
  features: string[];
  caps: Record<string, string>;
};
type CatalogResponse = { offers: BillingOffer[]; asOf: string };

/** Caller supplies Identity's useWorkspaceApi request; its generation fence cancels stale workspace reads. */
export function useBillingCatalog(
  request: BillingApiRequest | undefined,
  enabled = true,
) {
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "unavailable">(
    request && enabled ? "loading" : "unavailable",
  );
  useEffect(() => {
    let active = true;
    if (!request || !enabled) {
      setCatalog(null);
      setState("unavailable");
      return () => {
        active = false;
      };
    }
    setState("loading");
    request<CatalogResponse>("/api/billing/workspaces/:workspaceId/catalog")
      .then((value) => {
        if (active) {
          setCatalog(value);
          setState("ready");
        }
      })
      .catch(() => {
        if (active) {
          setCatalog(null);
          setState("unavailable");
        }
      });
    return () => {
      active = false;
    };
  }, [request, enabled]);
  return { catalog, state };
}

export function useBillingSummary(
  request: BillingApiRequest | undefined,
  enabled = true,
) {
  const [summary, setSummary] = useState<BillingSummary | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "unavailable">(
    request && enabled ? "loading" : "unavailable",
  );
  useEffect(() => {
    let active = true;
    if (!request || !enabled) {
      setSummary(null);
      setState("unavailable");
      return () => {
        active = false;
      };
    }
    setState("loading");
    request<BillingSummary>("/api/billing/workspaces/:workspaceId/summary")
      .then((value) => {
        if (active) {
          setSummary(value);
          setState("ready");
        }
      })
      .catch(() => {
        if (active) {
          setSummary(null);
          setState("unavailable");
        }
      });
    return () => {
      active = false;
    };
  }, [request, enabled]);
  return { summary, state };
}

export function BillingSettings({
  summary,
  offers,
  loading = false,
  message,
  request,
}: {
  summary?: BillingSummary | null;
  offers?: BillingOffer[];
  loading?: boolean;
  message?: string;
  request?: BillingApiRequest;
}) {
  const summaryQuery = useBillingSummary(request);
  const catalogQuery = useBillingCatalog(request);
  const currentSummary = summary === undefined ? summaryQuery.summary : summary;
  const currentOffers = offers ?? catalogQuery.catalog?.offers ?? [];
  const isLoading =
    loading ||
    summaryQuery.state === "loading" ||
    catalogQuery.state === "loading";
  const [interval, setInterval] = useState("Monthly");
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [feedbackCategory, setFeedbackCategory] = useState("other");
  const [feedbackMessage, setFeedbackMessage] = useState("");
  const [feedbackState, setFeedbackState] = useState("");
  const checkoutIdempotencyKey = useRef<string | null>(null);
  const yearly = interval.startsWith("Yearly");
  const selected = currentOffers.filter(
    (offer) => offer.interval === (yearly ? "year" : "month"),
  );
  async function startCheckout(offer: BillingOffer) {
    if (!request || checkoutBusy) return;
    setCheckoutBusy(true);
    setFeedbackState("");
    checkoutIdempotencyKey.current ??= crypto.randomUUID();
    try {
      const result = await request<{ checkoutUrl: string | null }>(
        "/api/billing/workspaces/:workspaceId/checkouts",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": checkoutIdempotencyKey.current,
          },
          body: JSON.stringify({
            catalogKey: offer.key,
            interval: offer.interval,
          }),
        },
      );
      if (!result.checkoutUrl) {
        setFeedbackState(
          "Checkout is pending provider confirmation. Retry shortly.",
        );
        return;
      }
      const checkoutUrl = new URL(result.checkoutUrl);
      if (
        checkoutUrl.protocol !== "https:" ||
        checkoutUrl.hostname !== "checkout.stripe.com"
      )
        throw new Error("Checkout URL failed validation.");
      window.location.assign(checkoutUrl.toString());
    } catch {
      setFeedbackState(
        "Checkout could not be started. Your request key is retained for safe retry.",
      );
    } finally {
      setCheckoutBusy(false);
    }
  }
  async function sendFeedback(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!request) return;
    setFeedbackState("Saving feedback…");
    try {
      await request("/api/billing/workspaces/:workspaceId/feedback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          category: feedbackCategory,
          message: feedbackMessage,
        }),
      });
      setFeedbackMessage("");
      setFeedbackState("Feedback saved.");
    } catch {
      setFeedbackState("Feedback could not be saved. Please retry.");
    }
  }
  return (
    <>
      <section className="surface ended-banner">
        <h2>
          {currentSummary?.plan
            ? `${currentSummary.plan.name} · ${currentSummary.plan.status}`
            : "Plan status unavailable"}
        </h2>
        <p>
          {currentSummary
            ? "This workspace’s current subscription and entitlements are verified below."
            : (message ??
              "Workspace billing is waiting for identity, approved catalog, and provider bindings.")}
        </p>
      </section>
      <div className="billing-period">
        <Pills
          items={["Monthly", "Yearly"]}
          value={interval}
          onChange={setInterval}
        />
      </div>
      <div className="plans">
        {isLoading ? (
          <section className="plan-card">
            <h2>Loading plans…</h2>
            <p role="status">Checking the approved catalog.</p>
          </section>
        ) : selected.length > 0 ? (
          selected.map((offer) => (
            <section className="plan-card" key={offer.key}>
              <h2>{offer.name}</h2>
              <p>{offer.description}</p>
              <div className="plan-price">
                <DotText
                  text={formatAmount(offer.amountMinor, offer.currency)}
                  height={33}
                />
                <span>per {offer.interval}</span>
              </div>
              <h3 className="label">Included features</h3>
              {offer.features.map((feature) => (
                <p key={feature}>{feature}</p>
              ))}
              <Button
                disabled={!request || checkoutBusy}
                onClick={() => void startCheckout(offer)}
              >
                {checkoutBusy ? "Starting checkout…" : `Choose ${offer.name}`}
              </Button>
            </section>
          ))
        ) : (
          <section className="plan-card">
            <h2>Plan offers unavailable</h2>
            <p>
              No approved {yearly ? "yearly" : "monthly"} offers are configured
              for this workspace.
            </p>
            <Button disabled>Checkout unavailable</Button>
          </section>
        )}
      </div>
      <section className="plan-card enterprise">
        <div>
          <h2>Custom plan</h2>
          <p>
            Custom pricing and caps appear here only after an approved catalog
            offer is configured.
          </p>
        </div>
        <div>
          <p>Enterprise pricing unavailable</p>
          <Button disabled>Contact sales</Button>
        </div>
      </section>
      <p className="muted small">
        Prices and payment actions require approved server configuration.
      </p>
      <section className="surface">
        <h2>Your spend</h2>
        <div className="two-columns">
          <div>
            <span className="label">Credits</span>
            <h2>
              <DotText
                text={currentSummary?.credits?.available ?? "—"}
                height={35}
              />{" "}
              credits
            </h2>
            <Info title="Reserved" description="Credits held for an operation.">
              <span>{currentSummary?.credits?.reserved ?? "Unavailable"}</span>
            </Info>
            <Info
              title="Plan credits"
              description="Available when a verified subscription is connected."
            >
              <span>Unavailable</span>
            </Info>
            <Info
              title="Extra credits"
              description="Persistent purchased balance, when configured."
            >
              <span>Unavailable</span>
            </Info>
          </div>
          <div>
            <h3>Workspace usage</h3>
            <p>Fuel: unavailable</p>
            <p>Storage: unavailable</p>
            <p>
              Limits are shown after the approved plan and workspace usage are
              verified.
            </p>
            <Button disabled>Manage usage</Button>
          </div>
        </div>
        <h3 className="label">Recent credits</h3>
        <p>
          {currentSummary
            ? "No ledger entries are available in this summary."
            : "Credit history is unavailable until the ledger service is connected."}
        </p>
      </section>
      <section className="surface section-space">
        <h2>Workspace access</h2>
        {currentSummary?.capabilities.map((item) => (
          <p key={item.capability}>
            {item.capability}: {item.decision} ({item.reason})
          </p>
        )) ?? <p>Entitlements unavailable.</p>}
        <div className="inline">
          <Button disabled>Manage billing</Button>
          <Button disabled>View invoices</Button>
        </div>
      </section>
      <section className="surface section-space">
        <h2 className="label">Billing feedback</h2>
        <p>
          Feedback is saved only after the workspace billing endpoint confirms
          it.
        </p>
        <form className="stack" onSubmit={(event) => void sendFeedback(event)}>
          <label>
            Feedback type
            <select
              value={feedbackCategory}
              onChange={(event) => setFeedbackCategory(event.target.value)}
            >
              <option value="too_expensive">Too expensive</option>
              <option value="not_ready">Not ready</option>
              <option value="missing_feature">Missing feature</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label>
            Message
            <textarea
              value={feedbackMessage}
              maxLength={2000}
              onChange={(event) => setFeedbackMessage(event.target.value)}
            />
          </label>
          <Button type="submit" disabled={!request || !currentSummary}>
            Send feedback
          </Button>
          {feedbackState && <p role="status">{feedbackState}</p>}
        </form>
      </section>
    </>
  );
}

export function BillingUnavailableAction({
  children,
  title,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <section className="surface section-space">
      <h2>{title}</h2>
      {children ?? (
        <p>
          This action is unavailable until billing is configured and verified
          for this workspace.
        </p>
      )}
    </section>
  );
}

export function BillingSidebarLink({
  request,
}: {
  request?: BillingApiRequest;
}) {
  const { summary, state } = useBillingSummary(request);
  const label =
    state === "loading" ? "Checking" : (summary?.plan?.status ?? "Unavailable");
  return (
    <Link href="/settings/billing" className="senna-status">
      <span>
        Guido <strong>{label}</strong>
      </span>
      <small>{summary?.plan?.name ?? "Plan status unavailable"}</small>
    </Link>
  );
}

export function BillingCreditBalance({
  request,
}: {
  request?: BillingApiRequest;
}) {
  const { summary, state } = useBillingSummary(request);
  const text =
    state === "loading"
      ? "Checking credits…"
      : summary?.credits?.available
        ? `${summary.credits.available} credits`
        : "Credits unavailable";
  return <small>{text}</small>;
}

function formatAmount(amountMinor: string, currency: string) {
  const value = Number(amountMinor);
  if (!Number.isSafeInteger(value) || value < 0 || !/^[A-Z]{3}$/.test(currency))
    return "Unavailable";
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency,
  }).format(value / 100);
}

function Info({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="info-row">
      <div>
        <strong>{title}</strong>
        <p>{description}</p>
      </div>
      <div className="row-control">{children}</div>
    </div>
  );
}
