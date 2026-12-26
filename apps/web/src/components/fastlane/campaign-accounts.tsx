"use client";

import { useCallback, useEffect, useState } from "react";
import {
  usePlanningFetch,
  usePlanningWorkspace,
} from "@/modules/planning/client/api";
import { Button } from "./ui";

type Kind = "organic" | "paid";
export type CampaignAccountRef = {
  kind: Kind;
  id: string;
  sourceVersion: string;
};
type Option = {
  id: string;
  label: string;
  connected: boolean;
  usable: boolean;
  version: string;
};
type Page = Option[] | "failed";
const names = { organic: "Organic", paid: "Paid" };

function kindsFor(channel: string): Kind[] {
  if (channel === "both") return ["organic", "paid"];
  if (channel === "organic" || channel === "paid") return [channel];
  return [];
}

// The selected revision belongs to the draft. A later lookup may explain
// what changed, but only a new selection may replace that revision.
export function useCampaignAccounts(editable: boolean) {
  const read = usePlanningFetch("resource-denied");
  const { generation, isCurrent } = usePlanningWorkspace();
  const [references, setReferences] = useState<CampaignAccountRef[]>([]);
  const [{ channel, revision, pages }, setLookup] = useState<{
    channel: string;
    revision: number;
    pages: Partial<Record<Kind, Page>>;
  }>({ channel: "", revision: 0, pages: {} });
  const refresh = useCallback((channel: string) => {
    setLookup((current) => ({
      channel,
      revision: current.revision + 1,
      pages: {},
    }));
  }, []);
  const restore = useCallback(
    (channel: string, refs: CampaignAccountRef[]) => {
      refresh(channel);
      setReferences(refs);
    },
    [refresh],
  );

  useEffect(() => {
    if (!editable) return;
    const controller = new AbortController();
    const load = async (kind: Kind) => {
      let page: Page;
      try {
        const response = await read<{ items: Option[] }>(
          `/api/planning/accounts?kind=${kind}`,
          { signal: controller.signal },
        );
        page = Array.isArray(response.items) ? response.items : "failed";
      } catch {
        page = "failed";
      }
      if (controller.signal.aborted || !isCurrent(generation)) return;
      setLookup((current) =>
        current.revision === revision
          ? { ...current, pages: { ...current.pages, [kind]: page } }
          : current,
      );
    };
    for (const kind of kindsFor(channel)) void load(kind);
    return () => controller.abort();
  }, [channel, revision, editable, read, generation, isCurrent]);

  const kinds = kindsFor(channel);
  const options = kinds.flatMap((kind) => {
    const page = pages[kind];
    return Array.isArray(page) ? page.map((item) => ({ ...item, kind })) : [];
  });
  const selected = references.map((ref) => {
    const option = options.find(
      (item) => item.kind === ref.kind && item.id === ref.id,
    );
    const state = !kinds.includes(ref.kind)
      ? "outside this channel"
      : !pages[ref.kind]
        ? "checking availability"
        : !option?.connected || !option.usable || !option.version
          ? "unavailable"
          : option.version !== ref.sourceVersion
            ? "changed since selection"
            : "";
    return { ...ref, option, state };
  });
  const needsReview =
    !kinds.length ||
    selected.some((item) => item.state) ||
    kinds.some((kind) => !selected.some((ref) => ref.kind === kind));
  const notices = kinds.map((kind) => {
    const page = pages[kind];
    if (!page)
      return (
        <p key={kind} role="status">
          Checking {kind} accounts…
        </p>
      );
    if (page === "failed")
      return (
        <p key={kind} role="status">
          {names[kind]} accounts are unavailable. You can save this draft, but
          review requires a verified {kind} account.
        </p>
      );
    if (!page.length)
      return (
        <p key={kind}>
          No {kind} accounts are connected. You can save this draft without one.
        </p>
      );
    return null;
  });
  const remove = (ref: CampaignAccountRef) =>
    setReferences((current) =>
      current.filter((item) => item.id !== ref.id || item.kind !== ref.kind),
    );
  return {
    channel,
    references,
    sameSelection: (saved: CampaignAccountRef[]) =>
      saved.length === references.length &&
      saved.every((item) =>
        references.some(
          (ref) =>
            ref.id === item.id &&
            ref.kind === item.kind &&
            ref.sourceVersion === item.sourceVersion,
        ),
      ),
    removePaid: () =>
      setReferences((current) => current.filter((ref) => ref.kind !== "paid")),
    restore,
    changeChannel: (next: string) => {
      if (next !== channel)
        restore(
          next,
          references.filter((ref) => kindsFor(next).includes(ref.kind)),
        );
    },
    needsReview,
    notices,
    summary:
      selected
        .map(
          ({ option, id, kind, state }) =>
            `${option?.label ?? `${names[kind]} account ${id}`}${state ? ` · ${state}` : ""}`,
        )
        .join(", ") || "Not set",
    choices: (
      <>
        {notices}
        {options.map((option) => {
          const ref = selected.find((item) => item.option === option);
          const usable =
            option.connected && option.usable && Boolean(option.version);
          return (
            <label key={`${option.kind}:${option.id}`} className="checkbox-row">
              <input
                type="checkbox"
                checked={Boolean(ref)}
                disabled={!usable && !ref}
                onChange={() => {
                  if (ref) remove(ref);
                  else if (usable)
                    setReferences((current) => [
                      ...current,
                      {
                        kind: option.kind,
                        id: option.id,
                        sourceVersion: option.version,
                      },
                    ]);
                }}
              />
              {option.label} · {option.kind}
              {!usable
                ? " · unavailable"
                : ref?.state
                  ? " · changed since selection. Clear and select again to use this version."
                  : ""}
            </label>
          );
        })}
        {selected
          .filter((ref) => !ref.option)
          .map((ref) => (
            <label className="checkbox-row" key={`${ref.kind}:${ref.id}`}>
              <input type="checkbox" checked onChange={() => remove(ref)} />
              {names[ref.kind]} account {ref.id} · {ref.state}
            </label>
          ))}
        {kinds.length ? (
          <Button onClick={() => refresh(channel)}>
            Refresh account choices
          </Button>
        ) : (
          <p>Choose where this campaign runs to see account choices.</p>
        )}
      </>
    ),
  };
}
