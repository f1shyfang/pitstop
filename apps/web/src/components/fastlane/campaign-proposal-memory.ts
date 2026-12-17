import {
  emptyProposalReview,
  type ProposalReviewState,
} from "@/modules/planning/client/campaign-proposal";
import type { WorkspaceChatRecovery } from "./workspace-chat-recovery";

/** Page-local only. An Identity-host epoch change makes all former reviews inaccessible. */
export class ProposalReviewMemory {
  state = emptyProposalReview();
  retained = true;
  private admitted = false;
  constructor(
    private readonly admit: () => boolean = () => true,
    private readonly release?: () => void,
  ) {}
  busy = false;
  owners = 0;
  expires = Date.now() + 900000;
  private revision = 0;
  private listeners = new Set<() => void>();
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.revision;
  update(patch: Partial<ProposalReviewState>) {
    if (!this.admitted) {
      this.retained = this.admit();
      this.admitted = this.retained;
    }
    if (this.retained) {
      this.state = { ...this.state, ...patch };
      const {
        open,
        pending,
        result,
        resultFromRead,
        detail,
        draft,
        needsReview,
      } = this.state;
      const unchanged =
        detail &&
        !needsReview &&
        JSON.stringify(detail.draft) === JSON.stringify(draft);
      if (
        !open &&
        !this.busy &&
        !pending &&
        !this.state.uncertain &&
        (result ||
          detail?.state === "superseded" ||
          unchanged ||
          (!detail && !draft))
      ) {
        // A hidden, settled review needs no private draft slot. A mounted
        // pointer still remembers the terminal receipt's version on reopen.
        this.release?.();
        this.admitted = false;
        this.state = { ...emptyProposalReview(), result, resultFromRead };
      }
    }
    this.revision++;
    for (const listener of this.listeners) listener();
  }
  attach() {
    this.owners++;
  }
  detach() {
    this.owners = Math.max(0, this.owners - 1);
    this.expires = Date.now() + 900000;
  }
}
const stores = new WeakMap<
  WorkspaceChatRecovery,
  { epoch: number; entries: Map<string, ProposalReviewMemory> }
>();
export function proposalReviewMemory(
  host: WorkspaceChatRecovery | null,
  key: string,
  epoch = host?.epoch,
) {
  if (!host) return new ProposalReviewMemory(() => false);
  let store = stores.get(host);
  if (!store || store.epoch !== epoch) {
    store = { epoch: epoch ?? host.epoch, entries: new Map() };
    stores.set(host, store);
  }
  for (const [id, entry] of store.entries) {
    // Never silently release an unresolved command, even when private draft text expires.
    if (
      !entry.owners &&
      !entry.busy &&
      entry.expires <= Date.now() &&
      !entry.state.pending
    )
      store.entries.delete(id);
  }
  let entry = store.entries.get(key);
  if (!entry) {
    const captured = store;
    // Closed message pointers do not consume recovery slots. Admit only deliberate inspection.
    const created = new ProposalReviewMemory(
      () => {
        if (host.epoch !== captured.epoch) return false;
        for (const [id, value] of captured.entries) {
          if (
            !value.owners &&
            !value.busy &&
            !value.state.pending &&
            value.expires <= Date.now()
          )
            captured.entries.delete(id);
        }
        const owner = captured.entries.get(key);
        if (owner ? owner !== created : captured.entries.size >= 50)
          return false;
        captured.entries.set(key, created);
        return true;
      },
      () => {
        if (captured.entries.get(key) === created) captured.entries.delete(key);
      },
    );
    entry = created;
  }
  return entry;
}
