"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { Button, DotText, Pills } from "@/components/fastlane/ui";

export type BillingSummary = {
  plan: { name: string; status: string } | null;
  credits: { available: string; reserved: string };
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
  const yearly = interval.startsWith("Yearly");
  const selected = currentOffers.filter(
    (offer) => offer.interval === (yearly ? "year" : "month"),
  );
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
              <Button disabled>Choose {offer.name}</Button>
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
                text={currentSummary?.credits.available ?? "—"}
                height={35}
              />{" "}
              credits
            </h2>
            <Info title="Reserved" description="Credits held for an operation.">
              <span>{currentSummary?.credits.reserved ?? "Unavailable"}</span>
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
        <Button disabled={!currentSummary}>Send feedback</Button>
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
        Relay <strong>{label}</strong>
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
      : summary?.credits.available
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
