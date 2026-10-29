"use client";

import Link from "next/link";
import { useCallback, useRef } from "react";
import {
  useWorkspace,
  type WorkspaceState,
} from "@/components/providers/workspace-provider";
import { ConnectionsClient } from "@/modules/publishing/client/connections-client";

function scopeKey(state: WorkspaceState): string {
  return JSON.stringify([
    state.status,
    state.actor?.id ?? null,
    state.selectedWorkspace?.id ?? null,
    state.generation,
  ]);
}

export function ExistingAccountSetup({
  notify,
}: {
  notify: (message: string) => void;
}) {
  const workspace = useWorkspace();
  const key = scopeKey(workspace);
  const latestNotify = useRef(notify);
  latestNotify.current = notify;
  const current = useRef(workspace.current);
  current.current = workspace.current;
  const scopedNotify = useCallback(
    (message: string) => {
      const authoritative = current.current();
      if (
        authoritative.status === "ready" &&
        authoritative.actor &&
        authoritative.selectedWorkspace &&
        scopeKey(authoritative) === key
      ) {
        latestNotify.current(message);
      }
    },
    [key],
  );

  if (workspace.status === "loading") {
    return <p role="status">Loading account and workspace access…</p>;
  }
  if (workspace.status === "signed_out") {
    return (
      <section className="surface section-space">
        <h2 className="label">Sign in to set up accounts</h2>
        <Link href="/sign-in">Sign in</Link>
      </section>
    );
  }
  if (workspace.status === "error") {
    return (
      <section className="surface section-space" role="alert">
        <h2 className="label">Account and workspace access could not load.</h2>
        <button
          type="button"
          className="button"
          onClick={() => void workspace.refresh()}
        >
          Retry
        </button>
      </section>
    );
  }
  if (!workspace.actor || !workspace.selectedWorkspace) {
    return (
      <section className="surface section-space">
        <h2 className="label">Choose a workspace to set up accounts</h2>
        <p>
          Select an available workspace or create one to connect social
          accounts.
        </p>
        <Link href="/settings/workspaces">Open workspaces</Link>
      </section>
    );
  }

  return (
    <>
      <section className="surface section-space">
        <h2 className="label">Connect accounts you already own</h2>
        <p>Supplier purchasing is deferred during the pilot.</p>
      </section>
      <ConnectionsClient key={key} notify={scopedNotify} />
    </>
  );
}
