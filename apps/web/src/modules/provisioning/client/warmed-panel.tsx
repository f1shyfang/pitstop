"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { ApiError, useWorkspaceApi } from "@/lib/client/api-fetch";
import { InfoRow } from "../../../components/fastlane/app";
import { Button, Pills } from "../../../components/fastlane/ui";
import type {
  ProvisioningAssignment,
  ProvisioningOffer,
  ProvisioningOrder,
  ProvisioningPlatform,
} from "../domain/model";

type OfferList = { items: ProvisioningOffer[]; nextCursor: string | null };
type OrderList = { items: ProvisioningOrder[]; nextCursor: string | null };
type AssignmentList = {
  items: ProvisioningAssignment[];
  nextCursor: string | null;
};

export function WarmedPanel(_props?: { workspace?: string }) {
  const workspace = useWorkspace();
  const { request } = useWorkspaceApi();
  const [platform, setPlatform] = useState<ProvisioningPlatform>("tiktok");
  const [offers, setOffers] = useState<ProvisioningOffer[]>([]);
  const [orders, setOrders] = useState<ProvisioningOrder[]>([]);
  const [assignments, setAssignments] = useState<ProvisioningAssignment[]>([]);
  const [message, setMessage] = useState(
    "Loading verified supplier offers and workspace orders…",
  );
  const [loading, setLoading] = useState(true);
  const [ordersLoaded, setOrdersLoaded] = useState(false);
  const [assignmentsLoaded, setAssignmentsLoaded] = useState(false);
  const [pendingKey, setPendingKey] = useState("");
  const workspaceKey = useMemo(
    () => workspace.selectedWorkspace?.id ?? "",
    [workspace.selectedWorkspace?.id],
  );
  const apiBase = "/api/provisioning/:workspaceId";
  const generation = useRef(0);

  useEffect(() => {
    if (workspace.status !== "ready" || !workspaceKey) {
      setOffers([]);
      setOrders([]);
      setAssignments([]);
      setOrdersLoaded(false);
      setAssignmentsLoaded(false);
      setLoading(false);
      setMessage(
        workspace.status === "loading"
          ? "Loading your workspace…"
          : "Choose an available workspace to view accounts.",
      );
      return;
    }
    const controller = new AbortController();
    let active = true;
    const currentGeneration = ++generation.current;
    setOffers([]);
    setOrders([]);
    setAssignments([]);
    setOrdersLoaded(false);
    setAssignmentsLoaded(false);
    setLoading(true);
    setMessage("Loading verified supplier offers and workspace orders…");
    async function load() {
      try {
        const [offerResult, orderResult, assignmentResult] =
          await Promise.allSettled([
            request<OfferList>(`${apiBase}/offers?platform=${platform}`, {
              signal: controller.signal,
            }),
            request<OrderList>(`${apiBase}/orders`, {
              signal: controller.signal,
            }),
            request<AssignmentList>(`${apiBase}/accounts`, {
              signal: controller.signal,
            }),
          ]);
        if (!active || currentGeneration !== generation.current) return;
        setOffers(
          offerResult.status === "fulfilled" &&
            Array.isArray(offerResult.value.items)
            ? offerResult.value.items
            : [],
        );
        if (orderResult.status === "fulfilled") {
          setOrders(
            Array.isArray(orderResult.value.items)
              ? orderResult.value.items
              : [],
          );
          setOrdersLoaded(true);
        }
        if (assignmentResult.status === "fulfilled") {
          setAssignments(
            Array.isArray(assignmentResult.value.items)
              ? assignmentResult.value.items
              : [],
          );
          setAssignmentsLoaded(true);
        }
        if (offerResult.status === "rejected") {
          setMessage(
            "Supplier catalogue is unavailable. Persisted workspace orders and assignments remain visible.",
          );
        } else if (
          orderResult.status === "rejected" ||
          assignmentResult.status === "rejected"
        ) {
          setMessage(
            "Some workspace data could not be loaded. Refresh to retry.",
          );
        } else {
          setMessage(
            offerResult.value.items?.length
              ? "Offers show factual supplier attributes and their verification window."
              : "No verified offers were returned by the configured supplier.",
          );
        }
      } finally {
        if (active && currentGeneration === generation.current)
          setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
      controller.abort();
    };
  }, [platform, workspaceKey, workspace.status, request]);

  async function requestOffer(offer: ProvisioningOffer) {
    const bodyValue = {
      offerId: offer.id,
      offerVersion: offer.version,
      quotedPriceMinor: offer.priceMinor,
      currency: offer.currency,
      quantity: 1 as const,
    };
    const idempotencyKey = getOrCreateKey(
      workspaceKey,
      `create:${offer.id}`,
      bodyValue,
    );
    const currentGeneration = generation.current;
    setPendingKey(offer.id);
    setMessage("Submitting your order request…");
    try {
      await request(`${apiBase}/orders`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify(bodyValue),
      });
      if (currentGeneration !== generation.current) return;
      clearKey(workspaceKey, `create:${offer.id}`);
      setMessage(
        "Order request saved. Check its payment and fulfillment state below before taking any further action.",
      );
      await reloadOrders(currentGeneration);
    } catch (error) {
      if (error instanceof ApiError && error.status < 500)
        clearKey(workspaceKey, `create:${offer.id}`);
      if (currentGeneration === generation.current)
        setMessage(
          error instanceof ApiError && error.code === "PROVIDER_UNAVAILABLE"
            ? "Ordering is unavailable because a required supplier, payment, or workspace service is not connected."
            : error instanceof ApiError
              ? error.message
              : "The result is uncertain. Retry this offer to reuse the same request key, or refresh the order list.",
        );
    } finally {
      if (currentGeneration === generation.current) setPendingKey("");
    }
  }

  async function cancelOrder(order: ProvisioningOrder) {
    const bodyValue = { expectedVersion: order.version };
    const idempotencyKey = getOrCreateKey(
      workspaceKey,
      `cancel:${order.id}`,
      bodyValue,
    );
    const currentGeneration = generation.current;
    setPendingKey(order.id);
    try {
      await request(`${apiBase}/orders/${order.id}/cancel`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify({ expectedVersion: order.version }),
      });
      if (currentGeneration !== generation.current) return;
      clearKey(workspaceKey, `cancel:${order.id}`);
      setMessage(
        "Cancellation state updated. The order remains on hold until any external outcome is known.",
      );
      await reloadOrders(currentGeneration);
    } catch (error) {
      if (error instanceof ApiError && error.status < 500)
        clearKey(workspaceKey, `cancel:${order.id}`);
      if (currentGeneration === generation.current)
        setMessage(
          error instanceof ApiError
            ? error.message
            : "The cancellation result is uncertain. Retry to reuse the same request key, or refresh the order list.",
        );
    } finally {
      if (currentGeneration === generation.current) setPendingKey("");
    }
  }

  async function reloadOrders(currentGeneration: number) {
    const [ordersResult, assignmentsResult] = await Promise.allSettled([
      request<OrderList>(`${apiBase}/orders`),
      request<AssignmentList>(`${apiBase}/accounts`),
    ]);
    if (currentGeneration === generation.current) {
      if (ordersResult.status === "fulfilled") {
        setOrders(
          Array.isArray(ordersResult.value.items)
            ? ordersResult.value.items
            : [],
        );
        setOrdersLoaded(true);
      }
      if (assignmentsResult.status === "fulfilled") {
        setAssignments(
          Array.isArray(assignmentsResult.value.items)
            ? assignmentsResult.value.items
            : [],
        );
        setAssignmentsLoaded(true);
      }
    }
  }

  async function assignOrder(order: ProvisioningOrder) {
    const bodyValue = { expectedVersion: order.version };
    const keyName = `assign:${order.id}`;
    const currentGeneration = generation.current;
    const idempotencyKey = getOrCreateKey(workspaceKey, keyName, bodyValue);
    setPendingKey(order.id);
    try {
      await request(`${apiBase}/orders/${order.id}/assign`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify(bodyValue),
      });
      if (currentGeneration !== generation.current) return;
      clearKey(workspaceKey, keyName);
      setMessage(
        "Account assignment saved. Publishing eligibility and connection remain separate.",
      );
      await reloadOrders(currentGeneration);
    } catch (error) {
      if (error instanceof ApiError && error.status < 500)
        clearKey(workspaceKey, keyName);
      if (currentGeneration === generation.current)
        setMessage(
          error instanceof ApiError
            ? error.message
            : "Assignment result is uncertain. Retry to reuse the same request key.",
        );
    } finally {
      if (currentGeneration === generation.current) setPendingKey("");
    }
  }

  async function releaseAssignment(assignment: ProvisioningAssignment) {
    const bodyValue = { expectedVersion: assignment.version };
    const keyName = `release:${assignment.id}`;
    const currentGeneration = generation.current;
    const idempotencyKey = getOrCreateKey(workspaceKey, keyName, bodyValue);
    setPendingKey(assignment.id);
    try {
      await request(`${apiBase}/assignments/${assignment.id}/release`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify(bodyValue),
      });
      if (currentGeneration !== generation.current) return;
      clearKey(workspaceKey, keyName);
      setMessage(
        "Assignment released. The account remains unavailable for general resale.",
      );
      await reloadOrders(currentGeneration);
    } catch (error) {
      if (error instanceof ApiError && error.status < 500)
        clearKey(workspaceKey, keyName);
      if (currentGeneration === generation.current)
        setMessage(
          error instanceof ApiError
            ? error.message
            : "Release result is uncertain. Retry to reuse the same request key.",
        );
    } finally {
      if (currentGeneration === generation.current) setPendingKey("");
    }
  }

  const currentOffers = offers.filter((offer) => offer.platform === platform);
  return (
    <>
      <p>
        Browse social accounts supplied by a configured provider. Attributes
        come from the supplier&apos;s latest verification. Assignment does not
        connect an account for publishing.
      </p>
      <Pills
        items={["TikTok", "Instagram"]}
        value={platform === "tiktok" ? "TikTok" : "Instagram"}
        onChange={(value) =>
          setPlatform(value === "TikTok" ? "tiktok" : "instagram")
        }
      />
      <section className="surface section-space" aria-live="polite">
        <h2 className="label">Supplier catalogue</h2>
        <p>{message}</p>
        {loading && <p className="muted">Loading…</p>}
        {!loading && !currentOffers.length && (
          <p className="muted">
            Offers appear here only when the supplier returned current,
            verifiable information.
          </p>
        )}
        {currentOffers.map((offer) => (
          <InfoRow
            key={offer.id}
            title={`${offer.platform === "tiktok" ? "TikTok" : "Instagram"} account · ${formatMoney(offer.priceMinor, offer.currency)}`}
            description={`${
              Object.entries(offer.attributes)
                .map(
                  ([key, value]) => `${labelAttribute(key)}: ${String(value)}`,
                )
                .join(" · ") || "Supplier provided no display attributes"
            }. Verified ${new Date(offer.verifiedAt).toLocaleString()}, valid until ${new Date(offer.validUntil).toLocaleString()}. ${offer.availableCount} reported available${offer.availability === "indicative" ? " (indicative)" : ""}.`}
          >
            <Button
              disabled={offer.availableCount < 1 || pendingKey === offer.id}
              onClick={() => void requestOffer(offer)}
            >
              {offer.availableCount < 1
                ? "Sold out"
                : pendingKey === offer.id
                  ? "Submitting…"
                  : "Request account"}
            </Button>
          </InfoRow>
        ))}
      </section>
      <section className="surface section-space">
        <h2 className="label">Workspace orders and accounts</h2>
        <p>
          Order, payment, recovery and assignment states are stored separately.
          Publishing connection status is managed in Integrations.
        </p>
        {ordersLoaded && orders.length === 0 ? (
          <p className="muted">
            No provisioning orders are recorded for this workspace.
          </p>
        ) : (
          orders.map((order) => (
            <InfoRow
              key={order.id}
              title={`Account request · ${order.fulfillment}`}
              description={`Payment: ${order.payment} · Recovery: ${order.recovery} · ${formatMoney(order.quotedPriceMinor, order.currency)} · ${new Date(order.createdAt).toLocaleDateString()}`}
            >
              {order.fulfillment === "pending" && !order.cancelRequestedAt && (
                <Button
                  disabled={pendingKey === order.id}
                  onClick={() => void cancelOrder(order)}
                >
                  {pendingKey === order.id ? "Updating…" : "Cancel request"}
                </Button>
              )}
              {order.fulfillment === "fulfilled" &&
                !assignments.some(
                  (assignment) =>
                    assignment.orderId === order.id &&
                    assignment.state === "active",
                ) && (
                  <Button
                    disabled={pendingKey === order.id}
                    onClick={() => void assignOrder(order)}
                  >
                    Assign account
                  </Button>
                )}
            </InfoRow>
          ))
        )}
      </section>
      {assignments.length > 0 && (
        <section className="surface section-space">
          <h2 className="label">Assigned accounts</h2>
          {assignments.map((assignment) => (
            <InfoRow
              key={assignment.id}
              title={`${assignment.platform === "tiktok" ? "TikTok" : "Instagram"} · ${assignment.state}`}
              description="Provisioning records the assignment; publishing connection and eligibility are checked separately."
            >
              {assignment.state === "active" && (
                <Button
                  disabled={pendingKey === assignment.id}
                  onClick={() => void releaseAssignment(assignment)}
                >
                  {pendingKey === assignment.id
                    ? "Updating…"
                    : "Release assignment"}
                </Button>
              )}
            </InfoRow>
          ))}
        </section>
      )}
      {!assignmentsLoaded && !loading && (
        <p className="muted">
          Assignment data could not be loaded. Refresh to retry.
        </p>
      )}
      <section className="surface section-space">
        <h2 className="label">Publishing connection</h2>
        <p>
          A provisioned account still needs a verified connection and
          eligibility check before publishing.
        </p>
        <Link href="/settings/integrations" className="button">
          Open Integrations
        </Link>
      </section>
      <Link href="/settings/billing" className="button">
        See plans
      </Link>
    </>
  );
}

function labelAttribute(key: string): string {
  return (
    (
      {
        ageMonths: "Account age (months)",
        region: "Region",
        language: "Language",
        niche: "Niche",
        verifiedFollowers: "Verified followers",
        profileStatus: "Profile status",
      } as Record<string, string>
    )[key] ?? key
  );
}

function formatMoney(amountMinor: number, currency: string): string {
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency,
  }).format(amountMinor / 100);
}

type StoredKey = { fingerprint: string; value: string };
const volatileKeys = new Map<string, StoredKey>();

function getOrCreateKey(
  workspace: string,
  action: string,
  body: unknown,
): string {
  const storageKey = `slowlane:provisioning:${workspace}`;
  const fingerprint = JSON.stringify(body);
  const id = `${storageKey}:${action}`;
  try {
    const stored = readKeys(storageKey).get(action);
    if (stored?.fingerprint === fingerprint) return stored.value;
    const next = { fingerprint, value: crypto.randomUUID() };
    const keys = readKeys(storageKey);
    keys.set(action, next);
    localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(keys)));
    volatileKeys.set(id, next);
    return next.value;
  } catch {
    const stored = volatileKeys.get(id);
    if (stored?.fingerprint === fingerprint) return stored.value;
    const next = { fingerprint, value: crypto.randomUUID() };
    volatileKeys.set(id, next);
    return next.value;
  }
}

function clearKey(workspace: string, action: string): void {
  const storageKey = `slowlane:provisioning:${workspace}`;
  try {
    const keys = readKeys(storageKey);
    keys.delete(action);
    localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(keys)));
  } catch {
    // Storage failure does not change the server operation; volatile keys are cleared as well.
  }
  volatileKeys.delete(`${storageKey}:${action}`);
}

function readKeys(storageKey: string): Map<string, StoredKey> {
  const value = localStorage.getItem(storageKey);
  if (!value) return new Map();
  try {
    const record = JSON.parse(value) as Record<string, StoredKey>;
    return new Map(
      Object.entries(record).filter(
        ([, entry]) =>
          typeof entry?.fingerprint === "string" &&
          typeof entry?.value === "string",
      ),
    );
  } catch {
    return new Map();
  }
}
