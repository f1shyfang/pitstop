"use client";

import { useAuth } from "@clerk/nextjs";
import type { FormEvent } from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useTransition,
} from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { ApiError, useWorkspaceApi } from "@/lib/client/api-fetch";
import { formatMinorUnits } from "../domain/advertising";
import type { AdvertisingCampaignCapacityAction } from "../infrastructure/pilot-campaign-actions";
import { CampaignCancelPanel } from "./campaign-cancel-panel";
import { CampaignCapacityArchive } from "./campaign-capacity-archive";
import { CampaignDraftCreate } from "./campaign-draft-create";
import { CampaignRemoteStopPanel } from "./campaign-remote-stop-panel";
import {
  ChildCreateRecoveryPanel,
  useChildCreateRecovery,
} from "./child-create-recovery";
import { MetaConnectionPanel } from "./meta-connection-panel";
import { SavedAdDraftEditor } from "./saved-ad-draft-editor";

type AdvertisingAccount = {
  id: string;
  connectionId: string;
  name: string;
  currency: string;
  timezone: string;
  state: string;
  revision: number;
  verifiedAt: string;
};

type Campaign = {
  id: string;
  name: string;
  objective: string | null;
  lifecycle: string;
  revision: number;
  accountId: string | null;
  amountMinor: string | null;
  currency: string | null;
  activationState: string;
  intentGeneration?: number;
  cancellationState?: string;
  remoteStopRequired?: boolean;
};
type Ad = {
  id: string;
  name: string;
  creativeReference: string | null;
  creativeVersion: string | null;
  message: string | null;
  destinationUrl: string | null;
  archivedAt: string | null;
};
type ReadyImage = {
  id: string;
  version: string;
  mimeType: string;
  bytes: number;
  width: number | null;
  height: number | null;
};
type AdSet = {
  id: string;
  name: string;
  targeting: Record<string, unknown>;
  placements: Record<string, unknown>;
  ads: Ad[];
  archivedAt: string | null;
};
type CampaignDetail = Campaign & {
  capacityLifecycle?: AdvertisingCampaignCapacityAction;
  adSets: AdSet[];
  startsAt: string | null;
  endsAt: string | null;
  displayTimezone: string | null;
  budgetMode: "daily" | "lifetime" | null;
  account: {
    id: string;
    name: string;
    currency: string;
    minorUnitExponent: number;
    providerTimezone: string;
    state: string;
  } | null;
};

function zonedParts(epochMs: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(epochMs));
  const get = (key: string) =>
    Number(parts.find((part) => part.type === key)?.value);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
}

function toZonedDateTimeLocal(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  const p = zonedParts(date.getTime(), timeZone);
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}T${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

function localDateTimeToIso(value: string, timeZone: string): string | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) throw new Error("Choose a valid local date and time.");
  const [, y, mo, d, h, mi] = match;
  const target = Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
  );
  const check = new Date(target);
  if (
    check.getUTCFullYear() !== Number(y) ||
    check.getUTCMonth() + 1 !== Number(mo) ||
    check.getUTCDate() !== Number(d) ||
    check.getUTCHours() !== Number(h) ||
    check.getUTCMinutes() !== Number(mi)
  )
    throw new Error("Choose a valid local date and time.");
  const offsetAt = (instant: number) => {
    const p = zonedParts(instant, timeZone);
    return (
      Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - instant
    );
  };
  const offsets = new Set(
    [-36, -12, 0, 12, 36].map((hours) => offsetAt(target + hours * 3_600_000)),
  );
  const candidates = [...offsets]
    .map((offset) => target - offset)
    .filter((instant) => {
      const p = zonedParts(instant, timeZone);
      return (
        p.year === Number(y) &&
        p.month === Number(mo) &&
        p.day === Number(d) &&
        p.hour === Number(h) &&
        p.minute === Number(mi) &&
        p.second === 0
      );
    });
  const unique = [...new Set(candidates)];
  if (unique.length === 0)
    throw new Error(
      "That local time does not exist in the selected timezone because of a clock change.",
    );
  if (unique.length > 1)
    throw new Error(
      "That local time occurs twice in the selected timezone. Choose a different time to avoid ambiguity.",
    );
  return new Date(unique[0]!).toISOString();
}

type ParentFields = Record<
  | "editedName"
  | "accountChoice"
  | "budgetAmount"
  | "budgetMode"
  | "budgetCurrency"
  | "startsAt"
  | "endsAt"
  | "timezone",
  string
>;
function parentFields(row: CampaignDetail, timeZone?: string): ParentFields {
  const zone =
    timeZone ??
    row.displayTimezone ??
    row.account?.providerTimezone ??
    Intl.DateTimeFormat().resolvedOptions().timeZone ??
    "UTC";
  let dateZone = zone;
  try {
    new Intl.DateTimeFormat("en", { timeZone: dateZone }).format(0);
  } catch {
    dateZone = row.displayTimezone ?? row.account?.providerTimezone ?? "UTC";
  }
  return {
    editedName: row.name,
    accountChoice: row.accountId ?? "",
    budgetAmount:
      row.amountMinor && row.currency
        ? formatMinorUnits(row.amountMinor, row.account?.minorUnitExponent ?? 2)
        : "",
    budgetMode: row.budgetMode ?? "daily",
    budgetCurrency: row.account?.currency ?? row.currency ?? "USD",
    startsAt: row.startsAt ? toZonedDateTimeLocal(row.startsAt, dateZone) : "",
    endsAt: row.endsAt ? toZonedDateTimeLocal(row.endsAt, dateZone) : "",
    timezone: zone,
  };
}
type ParentGroup = "name" | "account" | "budget";
type SettledParent = { group: ParentGroup; fields: ParentFields };
const parentGroups: Record<ParentGroup, (keyof ParentFields)[]> = {
  name: ["editedName"],
  account: ["accountChoice"],
  budget: [
    "budgetAmount",
    "budgetMode",
    "budgetCurrency",
    "startsAt",
    "endsAt",
    "timezone",
  ],
};
function parentMaterial(row: CampaignDetail, group: ParentGroup) {
  if (group === "name") return JSON.stringify(row.name);
  const account = [
    row.accountId,
    row.account?.currency,
    row.account?.minorUnitExponent,
    row.account?.providerTimezone,
    row.account?.state,
  ];
  const budget = [row.amountMinor, row.currency, row.budgetMode];
  return JSON.stringify(
    group === "account"
      ? [account, budget]
      : [account, budget, row.startsAt, row.endsAt, row.displayTimezone],
  );
}

export function PaidAdvertisingSettings() {
  const { request } = useWorkspaceApi();
  // A missing receipt can mean the original command is still in flight.
  // Recheck membership without unmounting an unchanged owner's draft.
  const { request: readCreationReceipt } = useWorkspaceApi("resource-missing");
  const workspace = useWorkspace();
  const auth = useAuth();
  const accountScopeKey = JSON.stringify({
    actor: workspace.actor?.id ?? "",
    workspace: workspace.selectedWorkspace?.id ?? "",
    generation: workspace.generation,
    role: workspace.selectedWorkspace?.role ?? "",
    session: auth.sessionId ?? "",
    signedIn: Boolean(auth.isLoaded && auth.isSignedIn),
    ready:
      workspace.status === "ready" &&
      Boolean(workspace.actor?.id && workspace.selectedWorkspace?.id) &&
      Boolean(auth.isLoaded && auth.isSignedIn && auth.sessionId),
  });
  const requestRef = useRef(request);
  requestRef.current = request;
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [campaignDataScope, setCampaignDataScope] = useState("");
  const visibleCampaigns =
    campaignDataScope === accountScopeKey ? campaigns : [];
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const [detail, setDetail] = useState<CampaignDetail | null>(null);
  const [detailDataScope, setDetailDataScope] = useState("");
  const [accountChoice, setAccountChoice] = useState("");
  const [acknowledgeAccountBudgetClear, setAcknowledgeAccountBudgetClear] =
    useState(false);
  const [accountResult, setAccountResult] = useState<{
    scopeKey: string;
    rows: AdvertisingAccount[];
  }>({ scopeKey: "", rows: [] });
  const advertisingAccounts =
    accountResult.scopeKey === accountScopeKey ? accountResult.rows : [];
  const accountSaveSequence = useRef(0);
  const detailReadSequence = useRef(0);
  const campaignListSequence = useRef(0);
  const detailReadController = useRef<AbortController | null>(null);
  const ownedControllers = useRef(new Set<AbortController>());
  const mounted = useRef(true);
  const liveAccountScope = useRef(accountScopeKey);
  const liveCampaignId = useRef(campaignId);
  const liveDetail = useRef(detail);
  const liveAccountChoice = useRef(accountChoice);
  const liveAccountAcknowledgement = useRef(acknowledgeAccountBudgetClear);
  liveAccountScope.current = accountScopeKey;
  liveCampaignId.current = campaignId;
  liveDetail.current = detail;
  liveAccountChoice.current = accountChoice;
  liveAccountAcknowledgement.current = acknowledgeAccountBudgetClear;
  const isOwner =
    workspace.status === "ready" &&
    workspace.selectedWorkspace?.role === "owner" &&
    Boolean(auth.isLoaded && auth.isSignedIn && auth.sessionId);
  const [editedName, setEditedName] = useState("");
  const [adSetName, setAdSetName] = useState("");
  const [country, setCountry] = useState("US");
  const [adSetForNewAd, setAdSetForNewAd] = useState("");
  const [adName, setAdName] = useState("");
  const [adMessage, setAdMessage] = useState("");
  const [destinationUrl, setDestinationUrl] = useState("");
  const [imageResult, setImageResult] = useState<{
    scope: string;
    items: ReadyImage[];
    nextCursor: string | null;
    loading: boolean;
    error: string;
    failedCursor: string | null;
  }>({
    scope: "",
    items: [],
    nextCursor: null,
    loading: false,
    error: "",
    failedCursor: null,
  });
  const imageReadSequence = useRef(0);
  const imageReadFlight = useRef<{ scope: string; sequence: number } | null>(
    null,
  );
  const imagesCurrent = imageResult.scope === accountScopeKey;
  const readyImages = imagesCurrent ? imageResult.items : [];
  const imagesLoading = !imagesCurrent || imageResult.loading;
  const [selectedImageVersion, setSelectedImageVersion] = useState("");
  const [selectedImageId, setSelectedImageId] = useState("");
  const [budgetAmount, setBudgetAmount] = useState("");
  const [budgetMode, setBudgetMode] = useState<"daily" | "lifetime">("daily");
  const [budgetCurrency, setBudgetCurrency] = useState("USD");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [timezone, setTimezone] = useState("UTC");
  const [acknowledgeBudgetClear, setAcknowledgeBudgetClear] = useState(false);
  const pendingParent = useRef(
    new Map<
      ParentGroup,
      {
        fields: ParentFields;
        alternate: Partial<ParentFields>;
        revision: number;
        acknowledged: boolean;
      }
    >(),
  );
  const parentBaseline = useRef<{
    row: CampaignDetail;
    fields: ParentFields;
  } | null>(null);
  const [parentReview, setParentReview] = useState<
    Record<ParentGroup, boolean>
  >({ name: false, account: false, budget: false });
  const parentReviewRef = useRef(parentReview);
  parentReviewRef.current = parentReview;
  const liveParentFields = useRef<ParentFields>({
    editedName,
    accountChoice,
    budgetAmount,
    budgetMode,
    budgetCurrency,
    startsAt,
    endsAt,
    timezone,
  });
  liveParentFields.current = {
    editedName,
    accountChoice,
    budgetAmount,
    budgetMode,
    budgetCurrency,
    startsAt,
    endsAt,
    timezone,
  };
  const installParentFields = useCallback(
    (row: CampaignDetail, preserve: boolean, settled?: SettledParent) => {
      const prior = parentBaseline.current;
      const current = liveParentFields.current;
      // Preserve later edits across an unavailable or stale first read. Only a
      // newer campaign revision can consume the submitted comparison.
      const comparison: Partial<ParentFields> = {};
      if (!preserve) pendingParent.current.clear();
      for (const [group, submitted] of pendingParent.current) {
        if (row.revision <= submitted.revision) continue;
        for (const key of parentGroups[group]) {
          if (submitted.acknowledged || current[key] !== submitted.fields[key])
            comparison[key] = submitted.fields[key];
          else if (submitted.alternate[key] !== undefined)
            comparison[key] = submitted.alternate[key];
        }
        pendingParent.current.delete(group);
      }
      if (settled)
        for (const key of parentGroups[settled.group])
          comparison[key] = settled.fields[key];
      const dirty = (key: keyof ParentFields) => {
        if (comparison[key] !== undefined)
          return current[key] !== comparison[key];
        return Boolean(preserve && prior && current[key] !== prior.fields[key]);
      };
      // Untouched dates keep their server instant when a staged timezone is retained.
      const next = parentFields(
        row,
        dirty("timezone") ? current.timezone : undefined,
      );
      const canonical = parentFields(row);
      const fields = { ...canonical };
      const setters: Record<keyof ParentFields, (value: string) => void> = {
        editedName: setEditedName,
        accountChoice: setAccountChoice,
        budgetAmount: setBudgetAmount,
        budgetMode: (value) => setBudgetMode(value as "daily" | "lifetime"),
        budgetCurrency: setBudgetCurrency,
        startsAt: setStartsAt,
        endsAt: setEndsAt,
        timezone: setTimezone,
      };
      for (const key of Object.keys(next) as (keyof ParentFields)[]) {
        if (dirty(key)) {
          // A later decision belongs to the submitted value, even if it returns
          // to the older baseline. Keep that comparison through later reads.
          fields[key] = comparison[key] ?? prior?.fields[key] ?? canonical[key];
        } else {
          setters[key](next[key]);
          fields[key] = next[key];
        }
      }
      const review = { name: false, account: false, budget: false };
      for (const group of Object.keys(parentGroups) as ParentGroup[]) {
        review[group] = Boolean(
          preserve &&
            (parentReviewRef.current[group] ||
              (prior &&
                parentMaterial(prior.row, group) !==
                  parentMaterial(row, group) &&
                parentGroups[group].some(dirty))),
        );
      }
      if (
        !preserve ||
        !prior ||
        parentMaterial(prior.row, "budget") !== parentMaterial(row, "budget")
      ) {
        setAcknowledgeBudgetClear(false);
        setAcknowledgeAccountBudgetClear(false);
      }
      parentBaseline.current = { row, fields };
      parentReviewRef.current = review;
      setParentReview(review);
    },
    [],
  );
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [parentPending, startTransition] = useTransition();
  const [originalImageId, setOriginalImageId] = useState("");
  const [originalImageVersion, setOriginalImageVersion] = useState("");
  const recoveryBase = {
    scopeKey: JSON.stringify([accountScopeKey, campaignId]),
    actorId: workspace.actor?.id ?? "",
    workspaceId: workspace.selectedWorkspace?.id ?? "",
    sessionId: auth.sessionId ?? "",
    membershipKey: workspace.selectedWorkspace?.joinedAt ?? "",
    owner: isOwner,
    authorityValid: () => {
      const current = workspace.current();
      return (
        current.status === "ready" &&
        current.actor?.id === workspace.actor?.id &&
        current.selectedWorkspace?.id === workspace.selectedWorkspace?.id &&
        current.selectedWorkspace?.role === "owner" &&
        current.generation === workspace.generation
      );
    },
    campaignId,
    canCreate:
      isOwner &&
      !parentPending &&
      detailDataScope === accountScopeKey &&
      campaignDataScope === accountScopeKey &&
      detail?.id === campaignId &&
      detail?.lifecycle === "draft" &&
      (!detail.cancellationState || detail.cancellationState === "none"),
    request,
    readCreationReceipt,
    readCurrent: async (minimum: number) => reloadDetail(minimum, true),
    onStatus: setMessage,
    onCurrentVerified: async () =>
      Boolean(await refresh(captureLocalDraftScope())),
  };
  const adSetCreation = useChildCreateRecovery({
    ...recoveryBase,
    operation: "adset.create",
  });
  const adCreation = useChildCreateRecovery({
    ...recoveryBase,
    operation: "ad.create",
  });
  const pending = parentPending || adSetCreation.busy || adCreation.busy;
  const childRecoveryBlocked = adSetCreation.blocked || adCreation.blocked;
  const visibleLoading = campaignDataScope !== accountScopeKey || loading;
  const [accountSaveUnresolvedState, setAccountSaveUnresolvedState] = useState<{
    scopeKey: string;
    campaignId: string;
  } | null>(null);
  const accountSaveUnresolved =
    accountSaveUnresolvedState?.scopeKey === accountScopeKey &&
    accountSaveUnresolvedState.campaignId === campaignId;

  const localDraftScope = JSON.stringify([accountScopeKey, campaignId]);
  const previousDraftScope = useRef(localDraftScope);
  const localDraftGeneration = useRef(0);
  const adEdits = useRef(0);
  const adSetEdits = useRef(0);
  useLayoutEffect(() => {
    if (previousDraftScope.current === localDraftScope) return;
    previousDraftScope.current = localDraftScope;
    localDraftGeneration.current++;
    // Uncommitted hierarchy fields belong to one authenticated campaign scope.
    // Refreshes and validation failures within that scope retain the draft.
    parentBaseline.current = null;
    pendingParent.current.clear();
    setParentReview({ name: false, account: false, budget: false });
    setEditedName("");
    setAdSetName("");
    setCountry("US");
    setOriginalImageId("");
    setOriginalImageVersion("");
    setAdSetForNewAd("");
    setAdName("");
    setAdMessage("");
    setDestinationUrl("");
    setSelectedImageId("");
    setBudgetAmount("");
    setBudgetMode("daily");
    setBudgetCurrency("USD");
    setStartsAt("");
    setEndsAt("");
    setTimezone("UTC");
    setAcknowledgeBudgetClear(false);
  }, [localDraftScope]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      detailReadSequence.current++;
      accountSaveSequence.current++;
      for (const controller of ownedControllers.current) controller.abort();
      ownedControllers.current.clear();
      detailReadController.current?.abort();
    };
  }, []);

  const refresh = useCallback(
    async (stillCurrent?: () => boolean) => {
      const requestedScope = accountScopeKey;
      if (
        !mounted.current ||
        liveAccountScope.current !== requestedScope ||
        stillCurrent?.() === false
      )
        return;
      const sequence = ++campaignListSequence.current;
      const latest = () =>
        mounted.current &&
        liveAccountScope.current === requestedScope &&
        campaignListSequence.current === sequence;
      const controller = new AbortController();
      ownedControllers.current.add(controller);
      setLoading(true);
      try {
        const rows = await requestRef.current<Campaign[]>(
          "/api/advertising/:workspaceId/campaigns",
          { signal: controller.signal },
        );
        if (!latest() || stillCurrent?.() === false) return;
        setCampaigns(rows);
        setCampaignDataScope(requestedScope);
        setMessage("");
        return rows;
      } catch (error) {
        if (!latest() || stillCurrent?.() === false) return;
        // A transient background failure doesn't invalidate an open local draft.
        if (
          !stillCurrent ||
          (error instanceof ApiError && [401, 403, 404].includes(error.status))
        ) {
          setCampaigns([]);
          setDetail(null);
          setDetailDataScope("");
          setCampaignDataScope(requestedScope);
        }
        setMessage(
          error instanceof ApiError
            ? error.message
            : "Campaign drafts could not be loaded.",
        );
      } finally {
        ownedControllers.current.delete(controller);
        controller.abort();
        if (latest()) setLoading(false);
      }
    },
    [accountScopeKey],
  );

  const loadImages = useCallback(
    async (cursor: string | null = null) => {
      const scope = accountScopeKey;
      if (
        !mounted.current ||
        liveAccountScope.current !== scope ||
        imageReadFlight.current?.scope === scope
      )
        return;
      const sequence = ++imageReadSequence.current;
      imageReadFlight.current = { scope, sequence };
      const valid = () =>
        mounted.current &&
        liveAccountScope.current === scope &&
        imageReadSequence.current === sequence;
      const controller = new AbortController();
      ownedControllers.current.add(controller);
      setImageResult((previous) => ({
        ...(previous.scope === scope
          ? previous
          : { scope, items: [], nextCursor: null, failedCursor: null }),
        loading: true,
        error: "",
      }));
      try {
        const query = new URLSearchParams({ limit: "25" });
        if (cursor !== null) query.set("cursor", cursor);
        const page = await requestRef.current<
          { items: ReadyImage[]; nextCursor: string | null } | ReadyImage[]
        >(`/api/advertising/:workspaceId/creative-assets?${query}`, {
          signal: controller.signal,
        });
        if (!valid()) return;
        // Accept the legacy array during rollout; it has no continuation.
        const items = Array.isArray(page) ? page : page.items;
        const nextCursor = Array.isArray(page) ? null : page.nextCursor;
        if (
          !Array.isArray(items) ||
          !(nextCursor === null || typeof nextCursor === "string") ||
          (nextCursor === cursor && cursor !== null)
        )
          throw new Error("Invalid image page.");
        setImageResult((previous) => {
          const merged = new Map(
            (cursor !== null && previous.scope === scope
              ? previous.items
              : []
            ).map((image) => [image.id, image]),
          );
          // A later page must not silently replace a selected version.
          for (const image of items)
            if (!merged.has(image.id)) merged.set(image.id, image);
          return {
            scope,
            items: [...merged.values()],
            nextCursor,
            loading: false,
            error: "",
            failedCursor: null,
          };
        });
      } catch (error) {
        if (!valid()) return;
        setImageResult((previous) => ({
          ...previous,
          scope,
          loading: false,
          failedCursor: cursor,
          items:
            error instanceof ApiError && [401, 403, 404].includes(error.status)
              ? []
              : previous.items,
          error:
            error instanceof ApiError
              ? error.message
              : "Creative images could not be loaded.",
        }));
      } finally {
        ownedControllers.current.delete(controller);
        controller.abort();
        if (imageReadFlight.current?.sequence === sequence)
          imageReadFlight.current = null;
      }
    },
    [accountScopeKey],
  );

  useEffect(() => {
    detailReadSequence.current++;
    detailReadController.current?.abort();
    detailReadController.current = null;
    accountSaveSequence.current++;
    for (const controller of ownedControllers.current) controller.abort();
    ownedControllers.current.clear();
    setCampaigns([]);
    setCampaignDataScope("");
    setCampaignId(null);
    setDetail(null);
    setDetailDataScope("");
    setAccountChoice("");
    setAcknowledgeAccountBudgetClear(false);
    setAccountSaveUnresolvedState(null);
    imageReadSequence.current++;
    imageReadFlight.current = null;
    setImageResult({
      scope: accountScopeKey,
      items: [],
      nextCursor: null,
      loading: true,
      error: "",
      failedCursor: null,
    });
    setSelectedImageId("");
    setSelectedImageVersion("");
    void refresh();
    void loadImages();
  }, [accountScopeKey, refresh, loadImages]);

  useEffect(() => {
    const requestedScope = accountScopeKey;
    const campaignKey = campaignId;
    const sequence = ++detailReadSequence.current;
    detailReadController.current?.abort();
    detailReadController.current = null;
    setDetail(null);
    setDetailDataScope("");
    if (!campaignKey) return;
    const controller = new AbortController();
    detailReadController.current = controller;
    const valid = () =>
      mounted.current &&
      liveAccountScope.current === requestedScope &&
      liveCampaignId.current === campaignKey &&
      detailReadSequence.current === sequence;
    void requestRef
      .current<CampaignDetail>(
        `/api/advertising/:workspaceId/campaigns/${encodeURIComponent(campaignKey)}`,
        { signal: controller.signal },
      )
      .then((row) => {
        if (valid() && row.id === campaignKey) {
          installParentFields(row, false);
          setDetail(row);
          setDetailDataScope(requestedScope);
          setAdSetForNewAd(row.adSets.find((set) => !set.archivedAt)?.id ?? "");
        }
      })
      .catch((error) => {
        if (
          !valid() ||
          (error instanceof DOMException && error.name === "AbortError")
        )
          return;
        setDetail(null);
        setDetailDataScope("");
        setMessage(
          error instanceof ApiError
            ? error.message
            : "Campaign details could not be loaded.",
        );
      })
      .finally(() => {
        if (detailReadController.current === controller)
          detailReadController.current = null;
        controller.abort();
      });
    return () => {
      controller.abort();
    };
  }, [campaignId, accountScopeKey, installParentFields]);

  const reloadDetail = async (
    minimumRevision = 0,
    preserveDrafts = true,
  ): Promise<CampaignDetail | false> => {
    const campaignKey = campaignId;
    const requestedScope = accountScopeKey;
    if (
      !campaignKey ||
      !mounted.current ||
      liveAccountScope.current !== requestedScope ||
      liveCampaignId.current !== campaignKey
    )
      return false;
    const priorRevision =
      liveDetail.current?.id === campaignKey
        ? liveDetail.current.revision
        : null;
    const sequence = ++detailReadSequence.current;
    detailReadController.current?.abort();
    const controller = new AbortController();
    detailReadController.current = controller;
    const valid = () =>
      mounted.current &&
      liveAccountScope.current === requestedScope &&
      liveCampaignId.current === campaignKey &&
      detailReadSequence.current === sequence &&
      (priorRevision === null ||
        (liveDetail.current?.id === campaignKey &&
          liveDetail.current.revision === priorRevision));
    try {
      const row = await requestRef.current<CampaignDetail>(
        `/api/advertising/:workspaceId/campaigns/${encodeURIComponent(campaignKey)}`,
        { signal: controller.signal },
      );
      if (
        !valid() ||
        row.id !== campaignKey ||
        !Number.isSafeInteger(row.revision) ||
        !Array.isArray(row.adSets) ||
        row.revision < Math.max(minimumRevision, priorRevision ?? 0)
      )
        return false;
      setDetail(row);
      setDetailDataScope(requestedScope);
      installParentFields(row, preserveDrafts);
      if (!preserveDrafts) {
        setAdSetForNewAd(
          (selected) =>
            selected || row.adSets.find((set) => !set.archivedAt)?.id || "",
        );
      }
      return row;
    } finally {
      if (detailReadController.current === controller)
        detailReadController.current = null;
      controller.abort();
    }
  };

  const recoverCampaignAccountState = () => {
    const scopeKey = accountScopeKey;
    const campaignKey = campaignId;
    const pendingReload = reloadDetail();
    const sequence = detailReadSequence.current;
    const valid = () =>
      mounted.current &&
      liveAccountScope.current === scopeKey &&
      liveCampaignId.current === campaignKey &&
      detailReadSequence.current === sequence;
    void pendingReload
      .then((loaded) => {
        if (!valid() || !loaded) return;
        setAccountSaveUnresolvedState((current) =>
          current?.scopeKey === scopeKey && current.campaignId === campaignKey
            ? null
            : current,
        );
        setMessage(
          "Current campaign state reloaded. Review the attachment before saving again.",
        );
      })
      .catch(() => {
        if (valid())
          setMessage(
            "Campaign detail could not be reloaded. Account saving remains blocked.",
          );
      });
  };

  function captureLocalDraftScope() {
    const scope = accountScopeKey;
    const selectedCampaign = campaignId;
    const generation = localDraftGeneration.current;
    return () =>
      mounted.current &&
      localDraftGeneration.current === generation &&
      liveAccountScope.current === scope &&
      liveCampaignId.current === selectedCampaign;
  }

  async function reloadChangedCampaign() {
    const valid = captureLocalDraftScope();
    await reloadDetail();
    await refresh(valid);
  }

  async function writeEditableParent(
    group: "name" | "budget",
    source: CampaignDetail,
    fields: ParentFields,
    campaign: Record<string, unknown>,
  ) {
    const previous = pendingParent.current.get(group);
    // At most one save can win a revision. When more than one reply is lost,
    // two distinct values per field suffice to detect any subsequent edit.
    const alternate: Partial<ParentFields> = {};
    if (previous && previous.revision === source.revision) {
      for (const key of parentGroups[group]) {
        const earlier = previous.fields[key];
        if (earlier !== fields[key]) alternate[key] = earlier;
        else if (previous.alternate[key] !== undefined)
          alternate[key] = previous.alternate[key];
      }
    }
    const submitted = {
      fields,
      alternate,
      revision: source.revision,
      acknowledged: false,
    };
    pendingParent.current.set(group, submitted);
    try {
      await requestRef.current<Campaign>(
        `/api/advertising/:workspaceId/campaigns/${encodeURIComponent(source.id)}`,
        {
          method: "PUT",
          body: JSON.stringify({ expectedRevision: source.revision, campaign }),
        },
      );
      submitted.acknowledged = true;
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408 &&
        pendingParent.current.get(group) === submitted
      ) {
        if (previous) pendingParent.current.set(group, previous);
        else pendingParent.current.delete(group);
      }
      throw error;
    }
  }

  function saveCampaign(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail || parentReview.name || !editedName.trim()) return;
    const submittedFields = { ...liveParentFields.current };
    const valid = captureLocalDraftScope();
    startTransition(async () => {
      try {
        if (!valid()) return;
        await writeEditableParent("name", detail, submittedFields, {
          name: editedName.trim(),
        });
        if (!valid()) return;
        setMessage("Campaign draft saved.");
        await Promise.all([
          refresh(valid),
          reloadDetail(detail.revision + 1, true),
        ]);
      } catch (error) {
        if (!valid()) return;
        setMessage(
          error instanceof ApiError
            ? error.message
            : "Campaign draft could not be saved.",
        );
      }
    });
  }

  function newAdSetBody(expectedRevision: number) {
    return {
      expectedRevision,
      adSet: {
        name: adSetName.trim(),
        targeting: {
          geo_locations: { countries: [country.trim().toUpperCase()] },
        },
        placements: {
          publisher_platforms: ["facebook"],
          facebook_positions: ["feed"],
        },
      },
    };
  }
  function newAdBody(expectedRevision: number, recovering = false) {
    return {
      expectedRevision,
      ad: {
        name: adName.trim(),
        creativeReference:
          recovering && originalImageId
            ? originalImageId
            : (selectedImage?.id ?? null),
        creativeVersion:
          recovering && originalImageVersion
            ? originalImageVersion
            : (selectedImage?.version ?? null),
        message: adMessage || null,
        destinationUrl: destinationUrl || null,
      },
    };
  }
  function createAdSet(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !detail ||
      pending ||
      !recoveryBase.canCreate ||
      childRecoveryBlocked ||
      !adSetName.trim() ||
      !/^[A-Z]{2}$/.test(country.trim().toUpperCase())
    )
      return;
    const valid = captureLocalDraftScope(),
      submittedEdits = adSetEdits.current;
    void adSetCreation.create(newAdSetBody(detail.revision), null, async () => {
      if (!valid()) return;
      if (adSetEdits.current === submittedEdits) setAdSetName("");
      return Boolean(await refresh(valid));
    });
  }
  function createAd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !detail ||
      pending ||
      !recoveryBase.canCreate ||
      childRecoveryBlocked ||
      !detail.adSets.some(
        (set) => set.id === adSetForNewAd && !set.archivedAt,
      ) ||
      !adName.trim() ||
      !selectedImage ||
      imagesLoading
    )
      return;
    const valid = captureLocalDraftScope(),
      submittedEdits = adEdits.current;
    void adCreation.create(
      newAdBody(detail.revision),
      adSetForNewAd,
      async () => {
        if (!valid()) return;
        if (adEdits.current === submittedEdits) {
          setAdName("");
          setAdMessage("");
          setDestinationUrl("");
          setSelectedImageId("");
        }
        return Boolean(await refresh(valid));
      },
    );
  }

  const selectedImage = readyImages.find(
    (image) =>
      image.id === selectedImageId && image.version === selectedImageVersion,
  );

  const currentAccount = detail?.accountId
    ? advertisingAccounts.find((account) => account.id === detail.accountId)
    : undefined;
  const nextAccount = accountChoice
    ? advertisingAccounts.find((account) => account.id === accountChoice)
    : undefined;
  const accountChangeNeedsClear = Boolean(
    detail &&
      detail.accountId !== (accountChoice || null) &&
      detail.amountMinor !== null &&
      (accountChoice === "" ||
        (nextAccount &&
          (detail.account?.currency ?? detail.currency) !==
            nextAccount.currency)),
  );

  function saveCampaignAccount() {
    if (
      !detail ||
      detail.accountId === (accountChoice || null) ||
      pending ||
      accountSaveUnresolved ||
      parentReview.account
    )
      return;
    const target = accountChoice
      ? advertisingAccounts.find((account) => account.id === accountChoice)
      : null;
    if (target && target.state !== "connected") return;
    const scopeKey = accountScopeKey;
    const campaignKey = detail.id;
    const expectedRevision = detail.revision;
    const sequence = ++accountSaveSequence.current;
    const controller = new AbortController();
    ownedControllers.current.add(controller);
    const submittedFields = { ...liveParentFields.current };
    const submittedAccountId = accountChoice || null;
    const submittedAcknowledgement = acknowledgeAccountBudgetClear;
    const valid = captureLocalDraftScope();
    const isCurrent = () =>
      valid() &&
      accountSaveSequence.current === sequence &&
      liveDetail.current?.id === campaignKey &&
      liveDetail.current.revision === expectedRevision;
    const path = `/api/advertising/:workspaceId/campaigns/${encodeURIComponent(campaignKey)}`;
    startTransition(async () => {
      try {
        await requestRef.current<Campaign>(path, {
          method: "PUT",
          body: JSON.stringify({
            expectedRevision,
            campaign: {
              accountId: submittedAccountId,
              acknowledgeBudgetClear: submittedAcknowledgement,
            },
          }),
          signal: controller.signal,
        });
        if (!isCurrent()) return;
        const [fresh, rows] = await Promise.all([
          requestRef.current<CampaignDetail>(path, {
            signal: controller.signal,
          }),
          requestRef.current<Campaign[]>(
            "/api/advertising/:workspaceId/campaigns",
            { signal: controller.signal },
          ),
        ]);
        if (!isCurrent()) return;
        installParentFields(fresh, true, {
          group: "account",
          fields: submittedFields,
        });
        setDetail(fresh);
        setDetailDataScope(scopeKey);
        setAccountSaveUnresolvedState((current) =>
          current?.scopeKey === scopeKey && current.campaignId === campaignKey
            ? null
            : current,
        );
        setAcknowledgeAccountBudgetClear(false);
        setCampaigns(rows);
        setCampaignDataScope(scopeKey);
        setMessage("Campaign account attachment saved.");
      } catch (error) {
        if (
          !isCurrent() ||
          (error instanceof DOMException && error.name === "AbortError")
        )
          return;
        let authoritative: CampaignDetail | null = null;
        try {
          const fresh = await requestRef.current<CampaignDetail>(path, {
            signal: controller.signal,
          });
          if (!isCurrent() || fresh.id !== campaignKey) return;
          authoritative = fresh;
        } catch {}
        if (!isCurrent()) return;
        setAccountSaveUnresolvedState((current) =>
          authoritative
            ? current?.scopeKey === scopeKey &&
              current.campaignId === campaignKey
              ? null
              : current
            : { scopeKey, campaignId: campaignKey },
        );
        setMessage(
          !authoritative
            ? "The campaign account save is uncertain. Current campaign state could not be reloaded, so another save is blocked until you reload campaign details."
            : error instanceof ApiError && error.code === "CONFLICT"
              ? "The campaign changed. Its current revision has been reloaded."
              : error instanceof ApiError
                ? error.message
                : authoritative.accountId === submittedAccountId
                  ? "The account attachment is saved; current campaign state was reloaded after an uncertain response."
                  : "The save could not be confirmed. Current campaign state was reloaded; review it before another deliberate save.",
        );
        if (authoritative) {
          installParentFields(authoritative, true);
          setDetail(authoritative);
          setDetailDataScope(scopeKey);
        }
      } finally {
        ownedControllers.current.delete(controller);
        controller.abort();
      }
    });
  }

  function changeDisplayTimezone(value: string) {
    const baseline = parentBaseline.current;
    if (baseline) {
      try {
        new Intl.DateTimeFormat("en", { timeZone: value }).format(0);
        const next = parentFields(baseline.row, value),
          fields = { ...baseline.fields };
        for (const key of ["startsAt", "endsAt"] as const) {
          if (liveParentFields.current[key] === baseline.fields[key]) {
            if (key === "startsAt") setStartsAt(next[key]);
            else setEndsAt(next[key]);
            fields[key] = next[key];
          }
        }
        parentBaseline.current = { ...baseline, fields };
      } catch {
        /* Keep an unfinished timezone edit without changing saved instants. */
      }
    }
    setTimezone(value);
  }

  function saveBudgetAndSchedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail || parentReview.budget) return;
    const hasAmount = Boolean(budgetAmount.trim());
    if (
      hasAmount &&
      !/^([A-Z]{3})$/.test(budgetCurrency.trim().toUpperCase())
    ) {
      setMessage("Choose a three-letter ISO currency for the offline budget.");
      return;
    }
    const currency =
      detail.account?.currency ??
      (hasAmount ? budgetCurrency.trim().toUpperCase() : null);
    const baseline = parentBaseline.current;
    const changedStart = !baseline || startsAt !== baseline.fields.startsAt;
    const changedEnd = !baseline || endsAt !== baseline.fields.endsAt;
    let startsAtIso: string | null | undefined;
    let endsAtIso: string | null | undefined;
    try {
      if (changedStart) startsAtIso = localDateTimeToIso(startsAt, timezone);
      if (changedEnd) endsAtIso = localDateTimeToIso(endsAt, timezone);
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Choose an unambiguous time in the selected timezone.",
      );
      return;
    }
    const submittedFields = { ...liveParentFields.current };
    const valid = captureLocalDraftScope();
    startTransition(async () => {
      try {
        if (!valid()) return;
        await writeEditableParent("budget", detail, submittedFields, {
          budgetMode: hasAmount ? budgetMode : null,
          amount: hasAmount ? budgetAmount.trim() : null,
          currency,
          ...(changedStart ? { startsAt: startsAtIso } : {}),
          ...(changedEnd ? { endsAt: endsAtIso } : {}),
          timezone: timezone.trim() || null,
          acknowledgeBudgetClear,
        });
        if (!valid()) return;
        setAcknowledgeBudgetClear(false);
        setMessage("Budget and schedule saved to the offline draft.");
        await Promise.all([
          refresh(valid),
          reloadDetail(detail.revision + 1, true),
        ]);
      } catch (error) {
        if (!valid()) return;
        setMessage(
          error instanceof ApiError
            ? error.message
            : "Budget and schedule could not be saved.",
        );
      }
    });
  }

  function archiveLocalDraft(path: string, label: string) {
    if (
      !detail ||
      !window.confirm(`Archive this ${label} from the unsent draft?`)
    )
      return;
    const valid = captureLocalDraftScope();
    startTransition(async () => {
      try {
        if (!valid()) return;
        await requestRef.current(path, {
          method: "DELETE",
          body: JSON.stringify({ expectedRevision: detail.revision }),
        });
        if (!valid()) return;
        setMessage(`${label} archived from the offline draft.`);
        await Promise.all([refresh(valid), reloadDetail()]);
      } catch (error) {
        if (!valid()) return;
        setMessage(
          error instanceof ApiError
            ? error.message
            : `${label} could not be archived.`,
        );
      }
    });
  }

  return (
    <section className="surface section-space">
      <h2>Paid advertising</h2>
      <MetaConnectionPanel
        onAccountsChange={(rows, scopeKey) => {
          if (mounted.current && scopeKey === accountScopeKey)
            setAccountResult({ scopeKey, rows });
        }}
      />
      <CampaignDraftCreate
        identityKey={JSON.stringify({
          actor: workspace.actor?.id ?? "",
          workspace: workspace.selectedWorkspace?.id ?? "",
        })}
        scopeKey={localDraftScope}
        disabled={!isOwner || pending}
        onStatus={setMessage}
        onCreated={async (id) => {
          const valid = captureLocalDraftScope();
          const rows = await refresh(valid);
          if (!valid() || !rows) return;
          if (!campaignId && rows.some((row) => row.id === id))
            setCampaignId(id);
          else
            setMessage(
              "Offline draft saved. Use Open campaign draft to switch campaigns.",
            );
        }}
      />
      {message && <p role="status">{message}</p>}
      <h3>Campaign drafts</h3>
      {visibleLoading ? (
        <p>Loading drafts…</p>
      ) : visibleCampaigns.length ? (
        <ul>
          {visibleCampaigns.map((campaign) => (
            <li key={campaign.id}>
              <strong>{campaign.name}</strong> · {campaign.lifecycle} · revision{" "}
              {campaign.revision}
              {!campaign.accountId && " · no ad account attached"}
            </li>
          ))}
        </ul>
      ) : (
        <p>No campaign drafts yet.</p>
      )}
      {visibleCampaigns.length > 0 && (
        <div>
          <label htmlFor="advertising-campaign-select">
            Open campaign draft
          </label>
          <select
            id="advertising-campaign-select"
            value={campaignId ?? ""}
            onChange={(event) => {
              detailReadSequence.current++;
              detailReadController.current?.abort();
              detailReadController.current = null;
              setDetail(null);
              setDetailDataScope("");
              setMessage("");
              setCampaignId(event.target.value || null);
            }}
          >
            <option value="">Choose a campaign</option>
            {visibleCampaigns.map((campaign) => (
              <option key={campaign.id} value={campaign.id}>
                {campaign.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {campaignId && isOwner && (
        <>
          <ChildCreateRecoveryPanel
            recovery={adSetCreation}
            label="ad set"
            disabled={pending}
            onRestore={() =>
              void adSetCreation.restore(
                newAdSetBody(adSetCreation.view.marker?.expectedRevision ?? 0),
                null,
              )
            }
          />
          <ChildCreateRecoveryPanel
            recovery={adCreation}
            label="ad"
            disabled={pending}
            onRestore={() =>
              void adCreation.restore(
                newAdBody(adCreation.view.marker?.expectedRevision ?? 0, true),
                adCreation.view.marker?.adSetId ?? null,
              )
            }
          />
          {adCreation.view.marker &&
            !adCreation.view.hasBody &&
            !adCreation.view.receipt && (
              <section aria-label="Original ad image recovery">
                <p>
                  Original ad set {adCreation.view.marker.adSetId}. Re-enter the
                  original image identity when its version is absent from
                  current choices.
                </p>
                <label htmlFor="original-ad-image">Original image ID</label>
                <input
                  id="original-ad-image"
                  maxLength={36}
                  value={originalImageId}
                  onChange={(event) => setOriginalImageId(event.target.value)}
                />
                <label htmlFor="original-ad-version">
                  Original image version
                </label>
                <input
                  id="original-ad-version"
                  maxLength={128}
                  value={originalImageVersion}
                  onChange={(event) =>
                    setOriginalImageVersion(event.target.value)
                  }
                />
              </section>
            )}
        </>
      )}
      {detail &&
        detail.id === campaignId &&
        detailDataScope === accountScopeKey &&
        campaignDataScope === accountScopeKey && (
          <div className="section-space">
            <h3>Draft details</h3>
            <CampaignCancelPanel
              campaign={detail}
              owner={isOwner}
              scopeKey={accountScopeKey}
              notify={setMessage}
              onChanged={reloadChangedCampaign}
            />
            <CampaignRemoteStopPanel
              campaign={detail}
              owner={isOwner}
              scopeKey={accountScopeKey}
              notify={setMessage}
              onChanged={reloadChangedCampaign}
            />
            <CampaignCapacityArchive
              campaignId={detail.id}
              identityKey={JSON.stringify({
                actor: workspace.actor?.id ?? "",
                workspace: workspace.selectedWorkspace?.id ?? "",
                campaign: detail.id,
              })}
              scopeKey={`${accountScopeKey}:${detail.id}:${detail.revision}:${detail.intentGeneration ?? ""}`}
              disabled={!isOwner || pending}
              action={detail.capacityLifecycle}
              onStatus={setMessage}
              onArchived={reloadChangedCampaign}
              onReload={async () => Boolean(await reloadDetail())}
            />
            {Object.values(parentReview).some(Boolean) && (
              <section aria-label="Changed campaign fields">
                <p>
                  Saved campaign fields changed at revision {detail.revision}.
                  Review the current values before keeping staged edits.
                </p>
                <p>
                  Current name {detail.name} · account{" "}
                  {detail.account?.name ?? detail.accountId ?? "unattached"} ·
                  budget{" "}
                  {detail.amountMinor === null
                    ? "none"
                    : `${detail.currency} ${formatMinorUnits(detail.amountMinor, detail.account?.minorUnitExponent ?? 2)}`}{" "}
                  · starts {detail.startsAt ?? "unset"} · ends{" "}
                  {detail.endsAt ?? "unset"} · timezone{" "}
                  {parentFields(detail).timezone}.
                </p>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    pendingParent.current.clear();
                    parentBaseline.current = {
                      row: detail,
                      fields: {
                        ...parentFields(detail, timezone),
                        timezone: parentFields(detail).timezone,
                      },
                    };
                    setParentReview({
                      name: false,
                      account: false,
                      budget: false,
                    });
                    setAcknowledgeBudgetClear(false);
                    setAcknowledgeAccountBudgetClear(false);
                  }}
                >
                  Keep staged campaign edits at revision {detail.revision}
                </button>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => installParentFields(detail, false)}
                >
                  Use current campaign fields
                </button>
              </section>
            )}
            <form onSubmit={saveCampaign}>
              <label htmlFor="advertising-edit-name">Campaign name</label>
              <input
                id="advertising-edit-name"
                maxLength={120}
                value={editedName}
                onChange={(event) => setEditedName(event.target.value)}
              />
              <button
                type="submit"
                disabled={pending || parentReview.name || !editedName.trim()}
              >
                Save name
              </button>
            </form>
            <p>
              Revision {detail.revision} ·{" "}
              {detail.accountId
                ? "ad account attached"
                : "no ad account attached"}
            </p>
            <section aria-labelledby="advertising-account-attachment-heading">
              <h4 id="advertising-account-attachment-heading">
                Campaign ad account
              </h4>
              {!isOwner && (
                <p>
                  Only a current workspace owner can change the campaign
                  account.
                </p>
              )}
              {detail.accountId && (
                <p>
                  Attached account:{" "}
                  {detail.account?.name ??
                    currentAccount?.name ??
                    "Saved account"}{" "}
                  ·{" "}
                  {detail.account?.state ??
                    currentAccount?.state ??
                    "state unavailable"}
                  . Saving an account change will not happen automatically.
                </p>
              )}
              <label htmlFor="advertising-account-select">
                Saved Meta account
              </label>
              <select
                id="advertising-account-select"
                value={accountChoice}
                disabled={!isOwner || pending || accountSaveUnresolved}
                onChange={(event) => {
                  setAccountChoice(event.target.value);
                  setAcknowledgeAccountBudgetClear(false);
                }}
              >
                <option value="">No account attached</option>
                {advertisingAccounts.map((account) => (
                  <option
                    key={account.id}
                    value={account.id}
                    disabled={
                      account.state !== "connected" &&
                      account.id !== detail.accountId
                    }
                  >
                    {account.name} · {account.currency} · {account.timezone} ·{" "}
                    {account.state.replaceAll("_", " ")}
                    {account.state !== "connected" ? " (unavailable)" : ""}
                  </option>
                ))}
                {detail.accountId &&
                  !advertisingAccounts.some(
                    (account) => account.id === detail.accountId,
                  ) && (
                    <option value={detail.accountId} disabled>
                      {detail.account?.name ?? "Attached account"} ·{" "}
                      {detail.account?.currency ?? "currency unavailable"} ·{" "}
                      {detail.account?.state ?? "unavailable"} (unavailable)
                    </option>
                  )}
              </select>
              {accountChangeNeedsClear && isOwner && (
                <label>
                  <input
                    type="checkbox"
                    checked={acknowledgeAccountBudgetClear}
                    onChange={(event) =>
                      setAcknowledgeAccountBudgetClear(event.target.checked)
                    }
                  />{" "}
                  I understand this account or currency change clears the saved
                  budget.
                </label>
              )}
              {accountSaveUnresolved && (
                <div role="alert">
                  <p>
                    The last save could not be confirmed because the current
                    campaign detail did not reload. Further account saves are
                    blocked until the server state is reloaded.
                  </p>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={recoverCampaignAccountState}
                  >
                    Reload campaign details
                  </button>
                </div>
              )}
              {isOwner && (
                <button
                  type="button"
                  disabled={
                    pending ||
                    accountSaveUnresolved ||
                    parentReview.account ||
                    detail.accountId === (accountChoice || null) ||
                    (accountChoice !== "" && !nextAccount) ||
                    (Boolean(nextAccount) &&
                      nextAccount?.state !== "connected") ||
                    (accountChangeNeedsClear && !acknowledgeAccountBudgetClear)
                  }
                  onClick={saveCampaignAccount}
                >
                  Save account attachment
                </button>
              )}
            </section>
            <form onSubmit={saveBudgetAndSchedule}>
              <h4>Campaign budget and schedule</h4>
              <label htmlFor="advertising-budget-mode">Budget mode</label>
              <select
                id="advertising-budget-mode"
                value={budgetMode}
                onChange={(event) =>
                  setBudgetMode(event.target.value as "daily" | "lifetime")
                }
              >
                <option value="daily">Daily</option>
                <option value="lifetime">Lifetime</option>
              </select>
              <label htmlFor="advertising-budget">Budget amount</label>
              <input
                id="advertising-budget"
                inputMode="decimal"
                value={budgetAmount}
                onChange={(event) => setBudgetAmount(event.target.value)}
                placeholder="Leave blank to remove the budget"
              />
              <label htmlFor="advertising-currency">Currency</label>
              <input
                id="advertising-currency"
                maxLength={3}
                value={detail.account?.currency ?? budgetCurrency}
                disabled={Boolean(detail.account)}
                onChange={(event) =>
                  setBudgetCurrency(event.target.value.toUpperCase())
                }
              />
              {detail.account && (
                <p>
                  Currency is fixed to the verified {detail.account.currency}{" "}
                  account.
                </p>
              )}
              <label htmlFor="advertising-start">Starts at</label>
              <input
                id="advertising-start"
                type="datetime-local"
                value={startsAt}
                onChange={(event) => setStartsAt(event.target.value)}
              />
              <label htmlFor="advertising-end">Ends at</label>
              <input
                id="advertising-end"
                type="datetime-local"
                value={endsAt}
                onChange={(event) => setEndsAt(event.target.value)}
              />
              <label htmlFor="advertising-timezone">Display timezone</label>
              <input
                id="advertising-timezone"
                maxLength={128}
                value={timezone}
                onChange={(event) => changeDisplayTimezone(event.target.value)}
              />
              {detail.amountMinor !== null && (
                <label>
                  <input
                    type="checkbox"
                    checked={acknowledgeBudgetClear}
                    onChange={(event) =>
                      setAcknowledgeBudgetClear(event.target.checked)
                    }
                  />{" "}
                  I understand a currency/account change clears the saved
                  budget.
                </label>
              )}
              <button
                type="submit"
                disabled={
                  pending ||
                  parentReview.budget ||
                  (Boolean(detail.accountId) &&
                    budgetCurrency !==
                      (detail.account?.currency ?? budgetCurrency))
                }
              >
                Save budget and schedule
              </button>
            </form>
            <form
              onSubmit={createAdSet}
              onChange={() => {
                adSetEdits.current++;
              }}
            >
              <label htmlFor="advertising-adset-name">New ad set</label>
              <input
                id="advertising-adset-name"
                maxLength={120}
                value={adSetName}
                onChange={(event) => setAdSetName(event.target.value)}
                placeholder="Ad set name"
              />
              <label htmlFor="advertising-country">Country code</label>
              <input
                id="advertising-country"
                maxLength={2}
                value={country}
                onChange={(event) =>
                  setCountry(event.target.value.toUpperCase())
                }
              />
              <button
                type="submit"
                disabled={
                  pending ||
                  !recoveryBase.canCreate ||
                  childRecoveryBlocked ||
                  !adSetName.trim() ||
                  !/^[A-Z]{2}$/.test(country)
                }
              >
                Add ad set
              </button>
            </form>
            {detail.adSets.map((set) => (
              <section key={set.id}>
                <h4>
                  {set.name}
                  {set.archivedAt ? " · archived" : ""}
                </h4>
                <SavedAdDraftEditor
                  key={`${localDraftScope}:${set.id}:edit`}
                  scopeKey={localDraftScope}
                  owner={isOwner}
                  disabled={pending}
                  campaign={detail}
                  adSetId={set.id}
                  targetId={set.id}
                  kind="ad set"
                  name={set.name}
                  archived={Boolean(set.archivedAt)}
                  images={readyImages}
                  imagesLoading={imagesLoading}
                  onReloadImages={() => void loadImages()}
                  readCurrent={(minimum) => reloadDetail(minimum, true)}
                  onSaved={() => refresh(captureLocalDraftScope())}
                />
                {!set.archivedAt && (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() =>
                      archiveLocalDraft(
                        `/api/advertising/:workspaceId/campaigns/${encodeURIComponent(detail.id)}/ad-sets/${encodeURIComponent(set.id)}`,
                        "ad set",
                      )
                    }
                  >
                    Archive ad set
                  </button>
                )}
                <ul>
                  {set.ads.map((ad) => (
                    <li key={ad.id}>
                      {ad.name}
                      {ad.archivedAt
                        ? " · archived"
                        : ad.message
                          ? ` · ${ad.message}`
                          : " · creative incomplete"}
                      <SavedAdDraftEditor
                        key={`${localDraftScope}:${ad.id}:edit`}
                        scopeKey={localDraftScope}
                        owner={isOwner}
                        disabled={pending}
                        campaign={detail}
                        adSetId={set.id}
                        targetId={ad.id}
                        kind="ad"
                        name={ad.name}
                        archived={Boolean(set.archivedAt || ad.archivedAt)}
                        images={readyImages}
                        imagesLoading={imagesLoading}
                        onReloadImages={() => void loadImages()}
                        readCurrent={(minimum) => reloadDetail(minimum, true)}
                        onSaved={() => refresh(captureLocalDraftScope())}
                      />
                      {!ad.archivedAt && !set.archivedAt && (
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() =>
                            archiveLocalDraft(
                              `/api/advertising/:workspaceId/campaigns/${encodeURIComponent(detail.id)}/ad-sets/${encodeURIComponent(set.id)}/ads/${encodeURIComponent(ad.id)}`,
                              "ad",
                            )
                          }
                        >
                          Archive
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {(detail.adSets.some((set) => !set.archivedAt) ||
              (adCreation.view.marker && !adCreation.view.receipt)) && (
              <form
                onSubmit={createAd}
                onChange={() => {
                  adEdits.current++;
                }}
              >
                <label htmlFor="advertising-adset-select">Ad set</label>
                <select
                  id="advertising-adset-select"
                  value={adSetForNewAd}
                  onChange={(event) => setAdSetForNewAd(event.target.value)}
                >
                  {!detail.adSets.some(
                    (set) => set.id === adSetForNewAd && !set.archivedAt,
                  ) && (
                    <option value={adSetForNewAd} disabled>
                      Choose an active ad set
                    </option>
                  )}
                  {detail.adSets
                    .filter((set) => !set.archivedAt)
                    .map((set) => (
                      <option key={set.id} value={set.id}>
                        {set.name}
                      </option>
                    ))}
                </select>
                <label htmlFor="advertising-ad-name">New ad</label>
                <input
                  id="advertising-ad-name"
                  maxLength={120}
                  value={adName}
                  onChange={(event) => setAdName(event.target.value)}
                  placeholder="Ad name"
                />
                <label htmlFor="advertising-ad-image">Ready image</label>
                <select
                  id="advertising-ad-image"
                  value={selectedImage ? selectedImageId : ""}
                  onChange={(event) => {
                    setSelectedImageId(event.target.value);
                    setSelectedImageVersion(
                      readyImages.find(
                        (image) => image.id === event.target.value,
                      )?.version ?? "",
                    );
                  }}
                >
                  <option value="">Choose an image</option>
                  {readyImages.map((image) => (
                    <option
                      key={`${image.id}:${image.version}`}
                      value={image.id}
                    >
                      {image.mimeType} · {image.width ?? "?"}×
                      {image.height ?? "?"} · {Math.ceil(image.bytes / 1024)} KB
                      · version {image.version} · {image.id}
                    </option>
                  ))}
                </select>
                {imagesLoading && <p role="status">Loading Creative images…</p>}
                {imagesCurrent && imageResult.error && (
                  <div role="alert">
                    <p>{imageResult.error}</p>
                    <button
                      type="button"
                      disabled={imagesLoading}
                      onClick={() => void loadImages(imageResult.failedCursor)}
                    >
                      Retry images
                    </button>
                  </div>
                )}
                {imagesCurrent &&
                  !imageResult.error &&
                  imageResult.nextCursor && (
                    <button
                      type="button"
                      disabled={imagesLoading}
                      onClick={() => void loadImages(imageResult.nextCursor)}
                    >
                      Load more images
                    </button>
                  )}
                <button
                  type="button"
                  disabled={imagesLoading}
                  onClick={() => void loadImages()}
                >
                  Refresh images
                </button>
                {selectedImageId && !selectedImage && (
                  <p role="alert">
                    The selected image version is no longer in these choices.
                    Select a current image before saving.
                  </p>
                )}
                {!imagesLoading &&
                  !imageResult.error &&
                  readyImages.length === 0 &&
                  !imageResult.nextCursor && (
                    <p>
                      No ready Creative images are available in this workspace.
                    </p>
                  )}
                <label htmlFor="advertising-ad-message">Copy</label>
                <textarea
                  id="advertising-ad-message"
                  maxLength={10000}
                  value={adMessage}
                  onChange={(event) => setAdMessage(event.target.value)}
                />
                <label htmlFor="advertising-ad-url">Destination URL</label>
                <input
                  id="advertising-ad-url"
                  type="url"
                  maxLength={2048}
                  value={destinationUrl}
                  onChange={(event) => setDestinationUrl(event.target.value)}
                  placeholder="https://example.com"
                />
                <button
                  type="submit"
                  disabled={
                    pending ||
                    !recoveryBase.canCreate ||
                    childRecoveryBlocked ||
                    imagesLoading ||
                    !adName.trim() ||
                    !selectedImage ||
                    !detail.adSets.some(
                      (set) => set.id === adSetForNewAd && !set.archivedAt,
                    )
                  }
                >
                  Save ad draft
                </button>
              </form>
            )}
            <button
              type="button"
              disabled
              title="Meta image upload, account credentials, and reviewed dispatch services are not bound yet"
            >
              Review and launch unavailable
            </button>
            <button
              type="button"
              disabled
              title="Activation route is not enabled until reviewed durable dispatch bindings are complete"
            >
              Activate unavailable
            </button>
          </div>
        )}
    </section>
  );
}
