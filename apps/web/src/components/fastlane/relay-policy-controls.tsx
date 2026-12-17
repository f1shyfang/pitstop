"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { useWorkspace } from "@/components/providers/workspace-provider";
import {
  idempotencyKey,
  usePlanningFetch,
} from "@/modules/planning/client/api";
import { InfoRow } from "./app";

const places = [
  "tiktok_direct",
  "tiktok_inbox",
  "instagram",
  "youtube",
  "warmed_tiktok",
  "warmed_instagram",
  "linkedin",
] as const;
type Place = (typeof places)[number];
const labels: Record<Place, string> = {
  tiktok_direct: "TikTok (direct)",
  tiktok_inbox: "TikTok (inbox)",
  instagram: "Instagram",
  youtube: "YouTube",
  warmed_tiktok: "Warmed TikTok",
  warmed_instagram: "Warmed Instagram",
  linkedin: "LinkedIn",
};
const policySchema = z.object({
  place: z.enum(places),
  enabled: z.boolean(),
  dailyLimit: z.number().int().min(1).max(10),
  version: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
const policyPage = z.object({
  items: z
    .array(policySchema)
    .max(7)
    .refine(
      (items) => new Set(items.map((item) => item.place)).size === items.length,
    ),
});
const supported = z.enum(["youtube", "instagram", "tiktok_direct"]);
const accountSchema = z.object({
  id: z.uuid(),
  label: z.string().min(1),
  version: z.string().regex(/^[a-f0-9]{64}$/),
  place: supported,
});
const accountsSchema = z.object({
  items: z
    .array(accountSchema)
    .refine(
      (items) =>
        new Set(items.map((item) => `${item.id}:${item.place}`)).size ===
        items.length,
    ),
  unavailablePlaces: z.array(z.string()),
});
type Policy = z.infer<typeof policySchema>;
type Account = z.infer<typeof accountSchema>;
type Draft = { value: string; baseVersion: number };
type Command = {
  nonce: object;
  key: string;
  body: string;
  place: Place;
  enabled: boolean;
  dailyLimit: number;
  expectedVersion: number;
  draftBase?: number;
  phase: "pending" | "uncertain" | "refused" | "acknowledged";
  reviewAfter: number;
};
const scope = (workspace: ReturnType<typeof useWorkspace>) =>
  JSON.stringify([
    workspace.status,
    workspace.actor?.id,
    workspace.selectedWorkspace?.id,
    workspace.selectedWorkspace?.role,
    workspace.generation,
  ]);
export function RelayPolicyControls() {
  const workspace = useWorkspace();
  return <ScopedRelayPolicyControls key={scope(workspace)} />;
}
function ScopedRelayPolicyControls() {
  const workspace = useWorkspace(),
    request = usePlanningFetch(),
    scopeKey = scope(workspace);
  const latest = useRef(workspace);
  latest.current = workspace;
  const owner =
    workspace.status === "ready" &&
    workspace.selectedWorkspace?.role === "owner";
  const live = useRef(false),
    policySequence = useRef(0),
    accountSequence = useRef(0),
    lastRead = useRef(0),
    floors = useRef<Partial<Record<Place, number>>>({}),
    policyController = useRef<AbortController | null>(null),
    accountController = useRef<AbortController | null>(null),
    writes = useRef(new Set<AbortController>());
  const [policies, setPolicies] = useState<Policy[]>([]),
    [policyState, setPolicyState] = useState<"loading" | "ready" | "error">(
      "loading",
    );
  const [accounts, setAccounts] = useState<Account[]>([]),
    [unavailable, setUnavailable] = useState<string[]>([]),
    [accountState, setAccountState] = useState<
      "loading" | "ready" | "error" | "review"
    >("loading");
  const [choices, setChoices] = useState<Partial<Record<Place, Account>>>({}),
    [drafts, setDrafts] = useState<Partial<Record<Place, Draft>>>({});
  const [command, setCommand] = useState<Command | null>(null),
    commandRef = useRef<Command | null>(null),
    [message, setMessage] = useState("");
  const [readVersion, setReadVersion] = useState(0);
  const current = useCallback(
    (write = false) => {
      const actual = latest.current.current();
      return (
        live.current &&
        scope(actual) === scopeKey &&
        actual.status === "ready" &&
        Boolean(actual.actor?.id && actual.selectedWorkspace?.id) &&
        (!write || actual.selectedWorkspace?.role === "owner")
      );
    },
    [scopeKey],
  );
  const loadPolicies = useCallback(async () => {
    if (!current()) return;
    const ticket = ++policySequence.current;
    policyController.current?.abort();
    const controller = new AbortController();
    policyController.current = controller;
    setPolicyState("loading");
    try {
      const page = policyPage.parse(
        await request<unknown>("/api/planning/relay-policies", {
          signal: controller.signal,
        }),
      );
      if (
        !current() ||
        ticket !== policySequence.current ||
        controller.signal.aborted
      )
        return false;
      for (const place of places) {
        if (
          (floors.current[place] !== undefined &&
            !page.items.some((item) => item.place === place)) ||
          (page.items.find((item) => item.place === place)?.version ?? 0) <
            (floors.current[place] ?? 0)
        )
          throw Error("Older policy read");
      }
      for (const item of page.items)
        floors.current[item.place] = Math.max(
          floors.current[item.place] ?? 0,
          item.version,
        );
      setPolicies(page.items);
      setPolicyState("ready");
      lastRead.current = ticket;
      setReadVersion(ticket);
      const active = commandRef.current;
      if (active?.phase === "acknowledged") {
        const saved = page.items.find((item) => item.place === active.place);
        if (saved && saved.version >= active.expectedVersion + 1) {
          setMessage(
            saved.enabled === active.enabled &&
              saved.dailyLimit === active.dailyLimit
              ? `${labels[active.place]} policy save recorded. Current version ${saved.version}.`
              : `Earlier ${labels[active.place]} save recorded. The current preference changed again at version ${saved.version}.`,
          );
          setDrafts((previous) => {
            const draft = previous[active.place];
            if (
              draft &&
              draft.value === String(active.dailyLimit) &&
              draft.baseVersion === active.draftBase &&
              saved.enabled === active.enabled &&
              saved.dailyLimit === active.dailyLimit
            ) {
              const next = { ...previous };
              delete next[active.place];
              return next;
            }
            return previous;
          });
          commandRef.current = null;
          setCommand(null);
        }
      }
      return true;
    } catch {
      if (
        current() &&
        ticket === policySequence.current &&
        !controller.signal.aborted
      )
        setPolicyState("error");
      return false;
    }
  }, [current, request]);
  const loadAccounts = useCallback(async () => {
    if (!current(true)) return;
    const ticket = ++accountSequence.current;
    accountController.current?.abort();
    const controller = new AbortController();
    accountController.current = controller;
    setAccountState("loading");
    setChoices({});
    setAccounts([]);
    try {
      const page = accountsSchema.parse(
        await request<unknown>("/api/planning/relay-policy-accounts", {
          signal: controller.signal,
        }),
      );
      if (
        !current(true) ||
        ticket !== accountSequence.current ||
        controller.signal.aborted
      )
        return;
      setAccounts(page.items);
      setUnavailable(page.unavailablePlaces);
      setAccountState("ready");
    } catch {
      if (
        current(true) &&
        ticket === accountSequence.current &&
        !controller.signal.aborted
      )
        setAccountState("error");
    }
  }, [current, request]);
  useEffect(() => {
    live.current = true;
    void loadPolicies();
    if (owner) void loadAccounts();
    return () => {
      live.current = false;
      policySequence.current++;
      accountSequence.current++;
      policyController.current?.abort();
      accountController.current?.abort();
      for (const controller of writes.current) controller.abort();
    };
  }, [loadPolicies, loadAccounts, owner]);
  const send = async (source: Command) => {
    if (!current(true) || commandRef.current?.phase === "pending") return;
    const pending = { ...source, phase: "pending" as const };
    commandRef.current = pending;
    setCommand(pending);
    setMessage("");
    policySequence.current++;
    policyController.current?.abort();
    const controller = new AbortController();
    writes.current.add(controller);
    const valid = () =>
      current(true) &&
      commandRef.current === pending &&
      !controller.signal.aborted;
    try {
      const saved = policySchema.parse(
        await request<unknown>(`/api/planning/relay-policies/${source.place}`, {
          method: "PATCH",
          headers: { "Idempotency-Key": source.key },
          body: source.body,
          signal: controller.signal,
        }),
      );
      if (!valid()) return;
      if (
        saved.place !== source.place ||
        saved.enabled !== source.enabled ||
        saved.dailyLimit !== source.dailyLimit ||
        saved.version !== source.expectedVersion + 1
      )
        throw Error("Unverified policy receipt");
      floors.current[source.place] = Math.max(
        floors.current[source.place] ?? 0,
        saved.version,
      );
      const acknowledged = { ...pending, phase: "acknowledged" as const };
      commandRef.current = acknowledged;
      setCommand(acknowledged);
      setChoices((previous) => ({ ...previous, [source.place]: undefined }));
      setMessage(
        "Policy save recorded. Reloading the current saved preference.",
      );
      await loadPolicies();
    } catch (error) {
      if (!valid()) return;
      const refused = Boolean(
        error &&
          typeof error === "object" &&
          "status" in error &&
          [400, 409, 422].includes(Number(error.status)),
      );
      const next = {
        ...pending,
        phase: refused ? ("refused" as const) : ("uncertain" as const),
        reviewAfter: policySequence.current,
      };
      commandRef.current = next;
      setCommand(next);
      if (refused && source.enabled) {
        setAccountState("review");
        setChoices({});
        setAccounts([]);
      }
      setMessage(
        refused
          ? "The policy save was refused. Reload saved preferences and compatible accounts, then review the current version before another change."
          : "The policy save outcome is unknown. Retry the exact request or review current preferences before stopping recovery. The earlier save may still take effect.",
      );
    } finally {
      writes.current.delete(controller);
    }
  };
  const update = (place: Place, enabled: boolean, dailyLimit: number) => {
    if (
      !current(true) ||
      commandRef.current ||
      policyState !== "ready" ||
      !Number.isInteger(dailyLimit) ||
      dailyLimit < 1 ||
      dailyLimit > 10
    )
      return;
    const existing = policies.find((item) => item.place === place),
      version = existing?.version ?? 0,
      draft = drafts[place];
    const choice = choices[place];
    if (
      enabled &&
      (!supported.safeParse(place).success ||
        accountState !== "ready" ||
        unavailable.includes(place) ||
        !choice ||
        !accounts.some(
          (item) =>
            item.id === choice.id &&
            item.version === choice.version &&
            item.place === place,
        ))
    )
      return;
    if (enabled && draft && draft.baseVersion !== version) return;
    const source: Command = {
      nonce: {},
      key: idempotencyKey(),
      place,
      enabled,
      dailyLimit,
      expectedVersion: version,
      draftBase: draft?.baseVersion,
      phase: "uncertain",
      reviewAfter: policySequence.current,
      body: JSON.stringify({
        expectedVersion: version,
        enabled,
        dailyLimit,
        ...(enabled && choice
          ? { account: { id: choice.id, version: choice.version } }
          : {}),
      }),
    };
    void send(source);
  };
  return (
    <section className="surface">
      <h2 className="label">Guido approval policies</h2>
      <p>
        Saved place preferences guide later checks. Publishing verifies account
        access, approval and scheduling separately.
      </p>
      {!owner && (
        <p className="muted">
          Workspace owners can change Guido approval policies.
        </p>
      )}
      {policyState === "loading" && (
        <p role="status">Loading saved approval preferences…</p>
      )}
      {policyState === "error" && (
        <p role="alert">
          Saved preferences could not be verified. Reload before changing them.
        </p>
      )}
      <button
        type="button"
        className="button"
        onClick={() => void loadPolicies()}
      >
        Reload saved policies
      </button>
      {owner && (
        <>
          <p>
            The selected account is used for this compatibility check. Future
            publishing requires its own account and approval checks.
          </p>
          {accountState === "loading" && (
            <p role="status">Loading compatible accounts…</p>
          )}
          {accountState === "review" && (
            <p role="status">
              Reload compatible accounts before another enabled change.
              Disabling a saved preference remains available.
            </p>
          )}
          {accountState === "error" && (
            <p role="status">
              Compatible accounts are unavailable. Disabling a saved preference
              remains available.
            </p>
          )}
          <button
            type="button"
            className="button"
            onClick={() => void loadAccounts()}
          >
            Reload compatible accounts
          </button>
        </>
      )}
      {message && <p role="status">{message}</p>}
      {command && (
        <section aria-label="Policy save recovery">
          <p>
            {labels[command.place]} · requested{" "}
            {command.enabled ? "enabled" : "disabled"} · daily limit{" "}
            {command.dailyLimit} · expected version {command.expectedVersion}.
          </p>
          {command.phase === "pending" && (
            <p role="status">Saving policy preference…</p>
          )}
          {command.phase === "uncertain" && (
            <button
              type="button"
              className="button"
              onClick={() => void send(command)}
            >
              Retry exact policy save
            </button>
          )}
          {command.phase === "acknowledged" && (
            <p>Save recorded. Current preference readback is still required.</p>
          )}
          {command.phase === "refused" && (
            <button
              type="button"
              className="button"
              disabled={
                policyState !== "ready" || readVersion <= command.reviewAfter
              }
              onClick={() => {
                if (!current(true) || lastRead.current <= command.reviewAfter)
                  return;
                const version =
                  policies.find((item) => item.place === command.place)
                    ?.version ?? 0;
                setDrafts((previous) => {
                  const draft = previous[command.place];
                  return draft
                    ? {
                        ...previous,
                        [command.place]: { ...draft, baseVersion: version },
                      }
                    : previous;
                });
                setChoices((previous) => ({
                  ...previous,
                  [command.place]: undefined,
                }));
                commandRef.current = null;
                setCommand(null);
                setMessage(
                  "Current preference reviewed. Choose an account again for an enabled change.",
                );
              }}
            >
              Review current {labels[command.place]} preference
            </button>
          )}
          {command.phase === "uncertain" && (
            <button
              type="button"
              className="button"
              onClick={() => {
                if (!current(true) || commandRef.current?.phase !== "uncertain")
                  return;
                commandRef.current = null;
                setCommand(null);
                setChoices((previous) => ({
                  ...previous,
                  [command.place]: undefined,
                }));
                setMessage(
                  "Policy recovery stopped. The earlier save may still take effect. Reload current preferences before a separate change.",
                );
                setPolicyState("error");
              }}
            >
              Stop policy recovery
            </button>
          )}
        </section>
      )}
      {places.map((place) => {
        const policy = policies.find((item) => item.place === place),
          enabled = policy?.enabled ?? false,
          limit = policy?.dailyLimit ?? 1,
          version = policy?.version ?? 0,
          draft = drafts[place],
          choice = choices[place];
        const compatible = accounts.filter((item) => item.place === place),
          support = supported.safeParse(place).success,
          accountReady =
            accountState === "ready" &&
            !unavailable.includes(place) &&
            Boolean(
              choice &&
                compatible.some(
                  (item) =>
                    item.id === choice.id && item.version === choice.version,
                ),
            );
        const known = policyState === "ready",
          stale = Boolean(draft && draft.baseVersion !== version),
          value = draft?.value ?? String(limit),
          valid = /^(?:[1-9]|10)$/.test(value);
        return (
          <InfoRow
            key={place}
            title={labels[place]}
            description="Place preference only. Account compatibility is checked before enabling."
          >
            <span>
              {known
                ? enabled
                  ? "Approval policy enabled"
                  : "Approval required"
                : "Saved approval state unverified"}
            </span>
            {known && (
              <p>
                Saved daily limit {limit} · version {version}.
              </p>
            )}
            {owner && support && (
              <label>
                Compatible account for {labels[place]}
                <select
                  value={
                    choice ? JSON.stringify([choice.id, choice.version]) : ""
                  }
                  disabled={
                    Boolean(command) ||
                    accountState !== "ready" ||
                    unavailable.includes(place)
                  }
                  onChange={(event) => {
                    if (!current(true) || commandRef.current) return;
                    const selected = compatible.find(
                      (item) =>
                        JSON.stringify([item.id, item.version]) ===
                        event.target.value,
                    );
                    setChoices((previous) => ({
                      ...previous,
                      [place]: selected,
                    }));
                  }}
                >
                  <option value="">Choose an account for this check</option>
                  {compatible.map((item) => (
                    <option
                      key={`${item.id}:${item.version}`}
                      value={JSON.stringify([item.id, item.version])}
                    >
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {owner && (!support || unavailable.includes(place)) && (
              <p>Account compatibility is unavailable for this place.</p>
            )}
            {owner &&
              support &&
              accountState === "ready" &&
              !unavailable.includes(place) &&
              compatible.length === 0 && (
                <p>No compatible account is currently available.</p>
              )}
            <label>
              Daily limit
              <input
                type="number"
                aria-label={`Daily limit for ${labels[place]}`}
                min="1"
                max="10"
                value={value}
                disabled={!owner || !enabled || Boolean(command) || !known}
                onChange={(event) => {
                  if (!current(true) || commandRef.current) return;
                  const next = event.target.value;
                  setDrafts((previous) => {
                    const result = { ...previous };
                    if (next === String(limit)) delete result[place];
                    else
                      result[place] = {
                        value: next,
                        baseVersion: previous[place]?.baseVersion ?? version,
                      };
                    return result;
                  });
                }}
              />
            </label>
            {draft && <p>Staged daily limit {value || "empty"}.</p>}
            {draft && !valid && <p>Choose a whole number from 1 to 10.</p>}
            {owner && stale && (
              <button
                type="button"
                className="button"
                disabled={Boolean(command) || !known}
                onClick={() => {
                  if (!current(true) || commandRef.current) return;
                  setDrafts((previous) => {
                    const draft = previous[place];
                    return draft
                      ? {
                          ...previous,
                          [place]: { ...draft, baseVersion: version },
                        }
                      : previous;
                  });
                  setChoices((previous) => ({
                    ...previous,
                    [place]: undefined,
                  }));
                }}
              >
                Keep staged {labels[place]} limit at version {version}
              </button>
            )}
            {owner && draft && (
              <button
                type="button"
                className="button"
                disabled={
                  Boolean(command) ||
                  !known ||
                  !enabled ||
                  !valid ||
                  stale ||
                  !accountReady
                }
                onClick={() => update(place, true, Number(value))}
              >
                Save {labels[place]} limit
              </button>
            )}
            {owner && (
              <button
                className={`switch ${enabled ? "on" : ""}`}
                role="switch"
                aria-checked={enabled}
                aria-label={`Enable ${labels[place]} policy`}
                type="button"
                disabled={
                  Boolean(command) ||
                  !known ||
                  (!enabled && (!accountReady || !support || stale))
                }
                onClick={() => update(place, !enabled, limit)}
              >
                <span />
              </button>
            )}
          </InfoRow>
        );
      })}
    </section>
  );
}
