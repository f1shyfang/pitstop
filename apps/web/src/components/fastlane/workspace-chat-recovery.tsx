"use client";
import { useAuth } from "@clerk/nextjs";
import {
  createContext,
  type ReactNode,
  useContext,
  useRef,
  useSyncExternalStore,
} from "react";
import type { WorkspaceState } from "@/components/providers/workspace-provider";
import type { SelectedMedia } from "./workspace-chat-media";
export type ChatIntent = "general" | "image" | "video" | "script" | "campaign";
export type ChatCommand = Readonly<{
  started: number;
  createKey: string;
  messageKey: string;
  text: string;
  intent: ChatIntent;
  mediaRefs?: readonly { id: string; version: number }[];
  body: string;
}>;
export type ChatRecoveryDraft = {
  message: string;
  intent: ChatIntent;
  selectedMedia: SelectedMedia[];
  pending: ChatCommand | null;
  expired: boolean;
  saved: string;
  error: string;
  thread: string | null;
};
type Entry = { draft: ChatRecoveryDraft; busy: boolean; expires: number };
export type ChatRecoveryTicket = { entry: Entry; command: ChatCommand };
export class WorkspaceChatRecovery {
  private authority: string | null = null;
  private subject = "";
  private path = "";
  private verified = false;
  private entry: Entry | null = null;
  private activeOwner: object | null = null;
  private revision = 0;
  private listeners = new Set<() => void>();
  enabled = false;
  epoch = 0;
  withdrawn = false;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.revision;
  private emit() {
    this.revision++;
    for (const listener of this.listeners) listener();
  }
  private reset() {
    this.entry = null;
    this.activeOwner = null;
    this.epoch++;
    this.withdrawn = false;
  }
  observe(
    identity: WorkspaceState,
    subject: string,
    path: string,
    authReady: boolean,
  ) {
    if (subject !== this.subject || path !== this.path) {
      this.reset();
      this.authority = null;
      this.subject = subject;
      this.path = path;
    }
    this.verified = false;
    this.enabled =
      authReady &&
      (identity.status === "loading"
        ? this.authority !== null
        : Boolean(
            identity.actor &&
              identity.selectedWorkspace &&
              typeof identity.selectedWorkspace.joinedAt === "string",
          ));
    if (
      !authReady ||
      identity.signOutPending ||
      identity.signOutFailure ||
      identity.status === "signed_out"
    ) {
      this.reset();
      this.authority = null;
      return;
    }
    // A transport error is not a membership decision. Keep the hidden entry
    // until a fresh ready snapshot can verify the exact original authority.
    if (identity.status === "loading" || identity.status === "error") {
      if (
        identity.actor &&
        identity.selectedWorkspace &&
        this.authority !== this.key(identity)
      ) {
        this.reset();
        this.authority = null;
      }
      return;
    }
    if (
      !identity.actor ||
      !identity.selectedWorkspace ||
      typeof identity.selectedWorkspace.joinedAt !== "string"
    ) {
      this.reset();
      this.authority = null;
      return;
    }
    const authority = this.key(identity);
    if (this.authority !== authority) {
      this.reset();
      this.authority = authority;
    }
    this.verified = true;
    if (
      this.entry &&
      !this.activeOwner &&
      !this.entry.busy &&
      this.entry.expires <= Date.now()
    ) {
      this.entry = null;
      this.withdrawn = true;
    }
  }
  private key(identity: WorkspaceState) {
    return JSON.stringify([
      identity.actor?.id,
      identity.selectedWorkspace?.id,
      identity.selectedWorkspace?.role,
      identity.selectedWorkspace?.joinedAt,
    ]);
  }
  attach(epoch: number, owner: object) {
    if (this.allowed(epoch)) this.activeOwner = owner;
  }
  detach(owner: object) {
    if (this.activeOwner !== owner) return;
    this.activeOwner = null;
    if (this.entry && !this.entry.draft.pending && !this.entry.busy)
      this.entry.expires = Date.now() + 900000;
  }
  allowed(epoch: number) {
    return this.verified && !this.withdrawn && epoch === this.epoch;
  }
  read() {
    return this.verified && !this.withdrawn ? this.entry?.draft : undefined;
  }
  busy() {
    return Boolean(this.entry?.busy);
  }
  capture(epoch: number, draft: ChatRecoveryDraft) {
    if (!this.allowed(epoch) || this.entry?.busy) return;
    if (this.entry?.draft.pending && this.entry.draft.pending !== draft.pending)
      return;
    if (
      !draft.message &&
      draft.intent === "general" &&
      !draft.selectedMedia.length &&
      !draft.pending &&
      !draft.saved
    ) {
      this.entry = null;
      return;
    }
    if (
      this.entry &&
      JSON.stringify(this.entry.draft) === JSON.stringify(draft)
    )
      return;
    this.entry = {
      draft,
      busy: false,
      expires: draft.pending
        ? draft.pending.started + 86400000
        : Date.now() + 900000,
    };
  }
  begin(
    epoch: number,
    draft: ChatRecoveryDraft,
    command: ChatCommand,
  ): ChatRecoveryTicket | null {
    if (!this.allowed(epoch) || this.entry?.busy) return null;
    const entry = {
      draft: { ...draft, pending: command, error: "" },
      busy: true,
      expires: command.started + 86400000,
    };
    this.entry = entry;
    this.emit();
    return { entry, command };
  }
  update(ticket: ChatRecoveryTicket, patch: Partial<ChatRecoveryDraft>) {
    if (this.entry === ticket.entry)
      this.entry.draft = { ...this.entry.draft, ...patch };
  }
  finish(ticket: ChatRecoveryTicket) {
    if (this.entry !== ticket.entry) return;
    this.entry.busy = false;
    this.entry.expires = this.entry.draft.pending
      ? this.entry.draft.pending.started + 86400000
      : Date.now() + 900000;
    this.emit();
  }
  release(epoch: number) {
    if (this.allowed(epoch) && this.entry && !this.entry.busy)
      this.entry.draft = { ...this.entry.draft, pending: null };
  }
  withdraw() {
    this.entry = null;
    this.activeOwner = null;
    this.withdrawn = true;
    this.epoch++;
    this.emit();
  }
}
const Context = createContext<WorkspaceChatRecovery | null>(null);
export function useWorkspaceChatRecoveryHost(
  identity: WorkspaceState,
  path: string,
) {
  const auth = useAuth(),
    store = useRef<WorkspaceChatRecovery | null>(null);
  if (!store.current) store.current = new WorkspaceChatRecovery();
  store.current.observe(
    identity,
    JSON.stringify([
      auth.userId,
      auth.sessionId,
      auth.isLoaded,
      auth.isSignedIn,
    ]),
    path,
    Boolean(auth.isLoaded && auth.isSignedIn && auth.userId && auth.sessionId),
  );
  return store.current;
}
export function WorkspaceChatRecoveryProvider({
  store,
  children,
}: {
  store: WorkspaceChatRecovery;
  children: ReactNode;
}) {
  return <Context.Provider value={store}>{children}</Context.Provider>;
}
const emptySubscribe = () => () => {},
  emptySnapshot = () => 0;
export function useWorkspaceChatRecovery() {
  const store = useContext(Context);
  useSyncExternalStore(
    store?.subscribe ?? emptySubscribe,
    store?.snapshot ?? emptySnapshot,
    emptySnapshot,
  );
  return store?.enabled ? store : null;
}
