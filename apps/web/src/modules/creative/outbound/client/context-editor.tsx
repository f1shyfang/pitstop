"use client";

import { useState } from "react";
import type { StudioActions } from "../application/service";
import type {
  Brief,
  Context,
  Mode,
  Prospect,
  Resolution,
} from "../domain/model";
import { reviewContext } from "../domain/policies";
import type { StudioDraft } from "../infrastructure/drafts";

type Props = {
  actions: StudioActions;
  run: (task: () => Promise<void>) => Promise<void>;
  current?: StudioDraft;
  complete: (view: StudioDraft) => void;
  cancel: () => void;
};

export function Evidence({ context }: { context: Context }) {
  return (
    <ul>
      {context.facts
        .filter((f) => f.classification === "confirmed")
        .map((f) => (
          <li key={f.id}>
            {f.attribute ?? f.subject} — {f.text} {f.sourceLabel} {f.sourceUrl}
          </li>
        ))}
    </ul>
  );
}

function decisions(context: Context, form: FormData): Resolution[] {
  return context.conflicts.map(({ id, factIds }, index) => {
    const selected = form.get(`decision-${index}`);
    if (selected === "exclude")
      return { choice: "exclude_all", conflictId: id };
    if (selected === "replace") {
      const original = context.facts.find((f) => factIds.includes(f.id));
      if (!original) throw new Error("Missing statement.");
      return {
        choice: "replace",
        conflictId: id,
        replacement: {
          id: crypto.randomUUID(),
          subject: original.subject,
          attribute: original.attribute,
          classification: "confirmed",
          text: String(form.get(`clarification-${index}`) ?? "").trim(),
        },
      };
    }
    return {
      choice: "select",
      conflictId: id,
      selectedFactId: String(selected),
    };
  });
}

export function ContextEditor({
  actions,
  run,
  current,
  complete,
  cancel,
}: Props) {
  const [mode, setMode] = useState<Mode>(
    current?.draft.mode ?? "connection_request",
  );
  const [source, setSource] = useState(current?.context);
  const [review, setReview] = useState<Context | undefined>(
    current?.context.status === "blocked" ? current.context : undefined,
  );
  const fields = source && reviewContext(source);
  async function prepare(data: FormData) {
    const field = (key: string) => String(data.get(key) ?? "").trim();
    // Carry forward only effective assertions. Excluded originals remain
    // available in immutable context history, never in new provider input.
    const facts =
      source?.facts.filter(
        (f) =>
          f.classification !== "excluded" &&
          !Object.values(source.fieldBindings).includes(f.id),
      ) ?? [];
    const briefIds = new Set(source?.briefSnapshot.facts.map((f) => f.id));
    const brief: Brief = {
      sender: field("sender"),
      offer: field("offer"),
      cta: field("cta"),
      audience: field("audience"),
      tone: field("tone"),
      language: "en",
      facts: facts.filter((f) => briefIds.has(f.id)),
    };
    const prospect: Prospect = {
      name: field("name"),
      role: field("role"),
      company: field("company"),
      profileUrl: source?.prospectSnapshot.profileUrl,
      facts: facts.filter((f) => !briefIds.has(f.id)),
    };
    const next = current
      ? await actions.revise(
          current.draft.id,
          current.draft.version,
          brief,
          prospect,
          source?.id,
        )
      : await actions.prepare(brief, prospect);
    setReview(next);
    setSource(next);
  }
  return (
    <>
      {current && (
        <button type="button" onClick={cancel}>
          Return without adopting changes
        </button>
      )}
      {review ? (
        <>
          <p role="status">Review result — {review.status}</p>
          <Evidence context={review} />
          {review.reviewFindings?.map((f) => (
            <p key={f.id}>{f.message}</p>
          ))}
          {review.conflicts.length ? (
            <form
              key={review.id}
              onSubmit={(event) => {
                event.preventDefault();
                const data = new FormData(event.currentTarget);
                void run(async () => {
                  const next = await actions.resolve(
                    review.id,
                    review.reviewVersion,
                    decisions(review, data),
                  );
                  setReview(next);
                  setSource(next);
                });
              }}
            >
              {review.conflicts.map((c, i) => (
                <fieldset key={c.id}>
                  <legend>{c.reason}</legend>
                  {review.facts
                    .filter((f) => c.factIds.includes(f.id))
                    .map((f) => (
                      <label key={f.id}>
                        <input
                          type="radio"
                          required
                          name={`decision-${i}`}
                          value={f.id}
                        />
                        Confirm {f.text} {f.sourceLabel} {f.sourceUrl}
                      </label>
                    ))}
                  <label>
                    <input
                      required
                      name={`decision-${i}`}
                      type="radio"
                      value="exclude"
                    />
                    Exclude all disputed statements
                  </label>
                  <label>
                    <input
                      required
                      name={`decision-${i}`}
                      type="radio"
                      value="replace"
                    />
                    Replace with a clarification
                  </label>
                  <label>
                    Clarification
                    <input name={`clarification-${i}`} maxLength={1000} />
                  </label>
                </fieldset>
              ))}
              <button type="submit">Review resolved context</button>
            </form>
          ) : (
            <>
              <button type="button" onClick={() => setReview(undefined)}>
                Revise details
              </button>
              {review.status === "clear" && (
                <button
                  type="button"
                  onClick={() =>
                    run(async () => {
                      complete(
                        current
                          ? await actions.adopt(
                              current.draft.id,
                              current.draft.version,
                              review.id,
                              review.reviewVersion,
                            )
                          : await actions.confirm(
                              review.id,
                              review.reviewVersion,
                              mode,
                            ),
                      );
                    })
                  }
                >
                  {current
                    ? "Adopt context and reset acceptance"
                    : "Confirm context"}
                </button>
              )}
            </>
          )}
        </>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            void run(() => prepare(data));
          }}
        >
          <label>
            Sender
            <input
              name="sender"
              required
              maxLength={200}
              defaultValue={fields?.brief.sender}
            />
          </label>
          <label>
            Offer
            <input
              name="offer"
              required
              maxLength={1000}
              defaultValue={fields?.brief.offer}
            />
          </label>
          <label>
            Audience
            <input
              name="audience"
              maxLength={1000}
              defaultValue={fields?.brief.audience}
            />
          </label>
          <label>
            Call to action
            <input
              name="cta"
              required
              maxLength={1000}
              defaultValue={fields?.brief.cta}
            />
          </label>
          <label>
            Tone
            <input
              name="tone"
              maxLength={200}
              defaultValue={fields?.brief.tone ?? "conversational"}
            />
          </label>
          <label>
            Recipient
            <input
              name="name"
              required
              maxLength={200}
              defaultValue={fields?.prospect.name}
            />
          </label>
          <label>
            Role
            <input
              name="role"
              maxLength={200}
              defaultValue={fields?.prospect.role}
            />
          </label>
          <label>
            Company
            <input
              name="company"
              maxLength={200}
              defaultValue={fields?.prospect.company}
            />
          </label>
          <p>Provide a role or company.</p>
          {!current && (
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
                <option value="existing_connection">Existing connection</option>
              </select>
            </label>
          )}
          <button type="submit">Review context</button>
        </form>
      )}
    </>
  );
}
