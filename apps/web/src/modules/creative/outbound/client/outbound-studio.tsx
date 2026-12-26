"use client";

import { useState } from "react";
import type { Quote } from "../application/billing";
import type { StudioActions } from "../application/service";
import {
  type Context,
  type Mode,
  type Slot,
  slotsForMode,
} from "../domain/model";
import {
  capForSlot,
  codePointCount,
  structuralFindings,
} from "../domain/policies";
import type { StudioDraft } from "../infrastructure/drafts";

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
  const [mode, setMode] = useState<Mode>("connection_request");
  const [context, setContext] = useState<Context>();
  const [view, setView] = useState<StudioDraft>();
  const [offer, setOffer] = useState<{ quote: Quote; key: string }>();
  const [pendingJob, setPendingJob] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [edit, setEdit] = useState<{ slot: Slot; text: string }>();
  const [output, setOutput] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function run(task: () => Promise<void>) {
    setBusy(true);
    setFailed(false);
    setOutput(undefined);
    try {
      await task();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  function replace(next: StudioDraft) {
    setView(next);
    setEdit(undefined);
    setOffer(undefined);
  }
  async function refresh(jobId: string, draftId: string) {
    const state = await actions.status(jobId);
    if (["succeeded", "failed", "cancelled", "blocked"].includes(state)) {
      replace(await actions.read(draftId));
      setPendingJob(undefined);
    }
    setStatus(state);
  }
  function editor({ draft, checks, choices }: StudioDraft) {
    const { id, version } = draft;
    const slots = slotsForMode(draft.mode);
    return (
      <>
        {status && <p role="status">Generation {status}</p>}
        {pendingJob ? (
          <>
            <button
              type="button"
              onClick={() => run(() => refresh(pendingJob, id))}
            >
              Check progress
            </button>
            <button
              type="button"
              onClick={() =>
                run(async () => {
                  await actions.cancel(pendingJob);
                  await refresh(pendingJob, id);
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
              onClick={() => run(async () => replace(await actions.read(id)))}
            >
              Reload draft
            </button>
            <button
              type="button"
              disabled={!!edit}
              onClick={() =>
                run(async () =>
                  setOffer({
                    quote: await actions.quote(id, version),
                    key: crypto.randomUUID(),
                  }),
                )
              }
            >
              Get generation quote
            </button>
            {offer && (
              <p>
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
                      );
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
              disabled={!!edit || !slots.every((s) => draft.acceptances[s])}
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
    <section>
      <h2>LinkedIn draft rehearsal</h2>
      <p>Use fictional details only. No message is sent.</p>
      {failed && (
        <p role="alert">
          Action failed. Check the details and reload the draft or request a
          fresh quote if needed.
        </p>
      )}
      <fieldset disabled={busy}>
        {view ? (
          editor(view)
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              const field = (key: string) => String(data.get(key) ?? "").trim();
              void run(async () =>
                setContext(
                  await actions.prepare(
                    {
                      sender: field("sender"),
                      offer: field("offer"),
                      cta: field("cta"),
                      audience: field("audience"),
                      tone: "conversational",
                      language: "en",
                      facts: [],
                    },
                    {
                      name: field("name"),
                      role: field("role"),
                      company: field("company"),
                      facts: [],
                    },
                  ),
                ),
              );
            }}
          >
            <fieldset disabled={!!context}>
              <label>
                Sender
                <input name="sender" required maxLength={200} />
              </label>
              <label>
                Offer
                <input name="offer" required maxLength={1000} />
              </label>
              <label>
                Audience
                <input name="audience" maxLength={1000} />
              </label>
              <label>
                Call to action
                <input name="cta" required maxLength={1000} />
              </label>
              <label>
                Recipient
                <input name="name" required maxLength={200} />
              </label>
              <label>
                Role
                <input name="role" maxLength={200} />
              </label>
              <label>
                Company
                <input name="company" maxLength={200} />
              </label>
              <p>Provide a role or company.</p>
              <label>
                Format
                <select
                  value={mode}
                  onChange={(event) =>
                    setMode(
                      event.target.value === "existing_connection"
                        ? "existing_connection"
                        : "connection_request",
                    )
                  }
                >
                  <option value="connection_request">Connection request</option>
                  <option value="existing_connection">
                    Existing connection
                  </option>
                </select>
              </label>
              <button type="submit">Review context</button>
            </fieldset>
            {context && (
              <>
                <p>Review result — {context.status}</p>
                {context.conflicts.map((c) => (
                  <p key={c.id}>{c.reason}</p>
                ))}
                {context.reviewFindings?.map((f) => (
                  <p key={f.id}>{f.message}</p>
                ))}
                <button type="button" onClick={() => setContext(undefined)}>
                  Revise details
                </button>
                {context.status === "clear" && (
                  <button
                    type="button"
                    onClick={() =>
                      run(async () =>
                        replace(
                          await actions.confirm(
                            context.id,
                            context.reviewVersion,
                            mode,
                          ),
                        ),
                      )
                    }
                  >
                    Confirm context
                  </button>
                )}
              </>
            )}
          </form>
        )}
      </fieldset>
    </section>
  );
}
