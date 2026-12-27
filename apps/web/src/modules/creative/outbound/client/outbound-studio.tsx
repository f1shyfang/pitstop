"use client";

import { useState } from "react";
import type { Quote } from "../application/billing";
import type { StudioActions } from "../application/service";
import { type Context, type Slot, slotsForMode } from "../domain/model";
import {
  capForSlot,
  codePointCount,
  structuralFindings,
} from "../domain/policies";
import type { StudioDraft } from "../infrastructure/drafts";

import { ContextEditor, Evidence } from "./context-editor";

const labels = {
  note: "Connection note",
  initial: "Opening message",
  follow_up_1: "First follow-up",
  follow_up_2: "Second follow-up",
};

type Props = {
  // The host must rotate this key for each workspace and sign-in session.
  scopeKey: string;
  actions: StudioActions;
};

// Deliberately unmounted. The only host is the local fixture harness.
export function OutboundStudio({ scopeKey, actions }: Props) {
  return <Session key={scopeKey} actions={actions} />;
}

function Session({ actions }: Pick<Props, "actions">) {
  const [revising, setRevising] = useState(false);
  const [saved, setSaved] =
    useState<Awaited<ReturnType<StudioActions["saved"]>>>();
  const [source, setSource] = useState<Context>();
  const [view, setView] = useState<StudioDraft>();
  const [offer, setOffer] = useState<{
    quote: Quote;
    key: string;
    target?: Slot;
  }>();
  const [pendingJob, setPendingJob] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [edit, setEdit] = useState<{ slot: Slot; text: string }>();
  const [output, setOutput] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [lost, setLost] = useState(false);
  if (lost)
    return (
      <p role="alert">
        Access to this draft is no longer available. Reopen the workspace.
      </p>
    );
  async function run(task: () => Promise<void>) {
    setBusy(true);
    setFailed(false);
    setOutput(undefined);
    try {
      await task();
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        ["NOT_FOUND", "UNAUTHENTICATED", "FORBIDDEN"].includes(
          String(error.code),
        )
      ) {
        setLost(true);
      }
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  function replace(next: StudioDraft) {
    setView(next);
    setSource(undefined);
    setSaved(undefined);
    setRevising(false);
    setEdit(undefined);
    setOffer(undefined);
  }
  async function resume(id: string) {
    const { view, job } = await actions.resume(id);
    replace(view);
    setPendingJob(
      job && ["queued", "running", "settling"].includes(job.state)
        ? job.id
        : undefined,
    );
    setStatus(job?.state);
  }
  function editor({
    draft,
    checks,
    choices,
    context,
    generatedIds,
  }: StudioDraft) {
    const blocked = context.status !== "clear";
    const otherMode =
      draft.mode === "connection_request"
        ? "existing_connection"
        : "connection_request";
    const quote = (target?: Slot) =>
      run(async () =>
        setOffer({
          quote: await actions.quote(draft.id, draft.version, target),
          target,
          key: crypto.randomUUID(),
        }),
      );
    const { id, version } = draft;
    const slots = slotsForMode(draft.mode);
    return (
      <>
        <h3>
          {context.prospectSnapshot.name} —{" "}
          {draft.mode === "connection_request"
            ? "Connection request"
            : "Existing connection"}
        </h3>
        {blocked && (
          <p role="alert">
            Conflicting context. Resolve the statements before generation or
            acceptance.
          </p>
        )}
        {status && <p role="status">Generation {status}</p>}
        {pendingJob ? (
          <>
            <button type="button" onClick={() => run(() => resume(id))}>
              Check progress
            </button>
            <button
              type="button"
              onClick={() =>
                run(async () => {
                  await actions.cancel(pendingJob);
                  await resume(id);
                })
              }
            >
              Cancel generation
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              disabled={!!edit}
              onClick={() => run(() => resume(id))}
            >
              Reload draft
            </button>
            <button
              type="button"
              disabled={!!edit || blocked}
              onClick={() =>
                run(async () => {
                  replace(
                    await actions.confirm(
                      context.id,
                      context.reviewVersion,
                      otherMode,
                    ),
                  );
                  setStatus(undefined);
                })
              }
            >
              Start separate{" "}
              {otherMode === "existing_connection"
                ? "existing connection"
                : "connection request"}{" "}
              draft
            </button>
            <button
              type="button"
              disabled={!!edit}
              onClick={() => {
                setSaved(undefined);
                setRevising(true);
                setOutput(undefined);
                setOffer(undefined);
              }}
            >
              Revise context
            </button>
            <button
              type="button"
              disabled={!!edit || blocked}
              onClick={() => quote()}
            >
              Get generation quote
            </button>
            {source && (
              <aside>
                <h4>Original generation context</h4>
                <Evidence context={source} />
                <button type="button" onClick={() => setSource(undefined)}>
                  Close evidence
                </button>
              </aside>
            )}
            {offer && (
              <p>
                {offer.target
                  ? `One alternative for ${labels[offer.target]}. `
                  : "Full set. "}
                Quote expires {offer.quote.expiresAt}.{" "}
                <button
                  type="button"
                  disabled={!!edit}
                  onClick={() =>
                    run(async () => {
                      const job = await actions.submit(
                        id,
                        version,
                        offer.quote,
                        offer.key,
                        true,
                        offer.target,
                      );
                      setSaved(undefined);
                      setPendingJob(job);
                      setOffer(undefined);
                      setStatus("queued");
                    })
                  }
                >
                  Generate for {offer.quote.units} test credits
                </button>
              </p>
            )}
            {slots.map((slot, i) => {
              const current = draft.selected[slot];
              const check = checks[slot];
              const accepted = draft.acceptances[slot];
              const editing = edit?.slot === slot;
              const text = editing ? edit.text : (current?.text ?? "");
              const problems = structuralFindings(text, slot);
              const warnings =
                check?.findings
                  .filter((f) => f.severity === "advisory")
                  .map((f) => f.id) ?? [];
              const ready = slots
                .slice(0, i)
                .every((previous) => draft.acceptances[previous]);
              return (
                <fieldset key={slot} disabled={!ready || (!!edit && !editing)}>
                  <legend>{labels[slot]}</legend>
                  {!ready && <p>Accept earlier steps first.</p>}
                  {current && i > 0 && !accepted && !check && (
                    <p>Review after earlier message changed.</p>
                  )}
                  {choices.some((c) => c.slot === slot) && (
                    <button
                      type="button"
                      disabled={!!edit || blocked}
                      onClick={() => quote(slot)}
                    >
                      Quote one alternative for {labels[slot]}
                    </button>
                  )}
                  {current && generatedIds.includes(current.id) && (
                    <button
                      type="button"
                      onClick={() =>
                        run(async () =>
                          setSource(await actions.source(id, current.id)),
                        )
                      }
                    >
                      Inspect generation context
                    </button>
                  )}
                  {choices
                    .filter((c) => c.slot === slot && c.id !== current?.id)
                    .map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        disabled={!!edit}
                        onClick={() =>
                          run(async () =>
                            replace(await actions.select(id, version, c.id)),
                          )
                        }
                      >
                        Use “{c.text}”
                      </button>
                    ))}
                  <textarea
                    aria-label={labels[slot]}
                    value={text}
                    onChange={(event) => {
                      setOutput(undefined);
                      setEdit({ slot, text: event.currentTarget.value });
                    }}
                  />
                  <p>
                    {codePointCount(text)} / {capForSlot(slot)}
                  </p>
                  {problems.map((f) => (
                    <p key={f.id}>{f.message}</p>
                  ))}
                  {editing ? (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          run(async () =>
                            replace(
                              await actions.edit(id, version, slot, text),
                            ),
                          )
                        }
                      >
                        Save revision
                      </button>
                      <button type="button" onClick={() => setEdit(undefined)}>
                        Discard changes
                      </button>
                    </>
                  ) : blocked ? (
                    <p>Resolve context first.</p>
                  ) : accepted ? (
                    <p>Accepted</p>
                  ) : check ? (
                    <>
                      {check.findings.map((f) => (
                        <p key={f.id}>{f.message}</p>
                      ))}
                      {check.status === "pass" ? (
                        <button
                          type="button"
                          onClick={() =>
                            run(async () =>
                              replace(
                                await actions.accept(
                                  id,
                                  version,
                                  slot,
                                  check.id,
                                  warnings,
                                ),
                              ),
                            )
                          }
                        >
                          {warnings.length
                            ? "Acknowledge warnings and accept"
                            : "Accept message"}
                        </button>
                      ) : (
                        <p>Resolve the review before accepting.</p>
                      )}
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={!current || problems.length > 0}
                      onClick={() =>
                        run(async () => {
                          await actions.validate(id, version, slot);
                          replace(await actions.read(id));
                        })
                      }
                    >
                      Validate message
                    </button>
                  )}
                </fieldset>
              );
            })}
            <button
              type="button"
              disabled={
                blocked || !!edit || !slots.every((s) => draft.acceptances[s])
              }
              onClick={() =>
                run(async () => setOutput(await actions.export(id, version)))
              }
            >
              Prepare manual copy
            </button>
            {output && (
              <textarea
                aria-label="Accepted text for manual copy"
                readOnly
                value={output}
              />
            )}
          </>
        )}
      </>
    );
  }
  return (
    <section aria-busy={busy}>
      <h2>LinkedIn draft rehearsal</h2>
      <p>Use fictional details only. No message is sent.</p>
      {failed && (
        <p role="alert">
          Action failed. Check the details and reload the draft or request a
          fresh quote if needed.
        </p>
      )}
      <fieldset disabled={busy}>
        {!revising && !pendingJob && (
          <button
            type="button"
            disabled={!!edit}
            onClick={() => run(async () => setSaved(await actions.saved()))}
          >
            Saved drafts
          </button>
        )}
        {saved && (
          <section>
            <h3>Saved drafts</h3>
            {!saved.items.length && <p>No saved drafts</p>}
            {saved.items.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={!!edit}
                onClick={() => run(() => resume(item.id))}
              >
                Open {item.recipient} —{" "}
                {item.mode === "connection_request"
                  ? "Connection request"
                  : "Existing connection"}
              </button>
            ))}
            {saved.offset > 0 && (
              <button
                type="button"
                onClick={() =>
                  run(async () =>
                    setSaved(
                      await actions.saved(Math.max(0, saved.offset - 25)),
                    ),
                  )
                }
              >
                Previous drafts
              </button>
            )}
            {saved.more && (
              <button
                type="button"
                onClick={() =>
                  run(async () =>
                    setSaved(await actions.saved(saved.offset + 25)),
                  )
                }
              >
                More drafts
              </button>
            )}
            <button type="button" onClick={() => setSaved(undefined)}>
              Close list
            </button>
          </section>
        )}
        {view && !revising ? (
          editor(view)
        ) : (
          <ContextEditor
            actions={actions}
            current={view}
            run={run}
            complete={replace}
            cancel={() => setRevising(false)}
          />
        )}
      </fieldset>
    </section>
  );
}
