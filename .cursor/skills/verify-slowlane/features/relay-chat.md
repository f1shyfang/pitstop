# Relay chat

A workspace member sends a message, sees a streamed reply or a clear error, and can reopen the database-backed conversation.

## Sub-features

- `relay-submit`: send a text prompt through the real composer.
- `relay-stream-stop`: streaming text and cancellation.
- `relay-reopen`: reload/recent-history persistence.

## How to get to it (user POV)

- Open Home (`/home`) and use its composer.
- Follow `New chat` in the sidebar or a conversation header to `/home/new`.
- Open a saved chat from recent history or its `/home/:id` URL.
- Studio can expose another Relay composer; cover it when present for the chosen Studio route. Do not confuse a creative draft form with Relay.

## Driving it with Playwright

Preconditions: real test-account session, selected UI-created workspace, and authorized OpenAI configuration for successful replies. The default verification launcher deliberately omits the model key; a successful-response journey is blocked until the instance is launched with `VERIFY_LIVE_RELAY=1` after reuse authorization. The flag includes only the existing model key/model setting. The executable authenticated harness drives Home submission and new-chat Stop. Do not copy the entire production environment.

- **Submit.** `await page.goto(baseURL + '/home/new')`; `await page.getByRole('textbox', {name:'Message Relay', exact:true}).fill('Suggest one short launch announcement')`; capture the filled composer, then `await page.getByRole('button', {name:'Send', exact:true}).click()`. Require the user message in `page.getByRole('log', {name:'Conversation with Relay'})` and a persisted `/home/:id` URL.
- **Stream.** Observe assistant content inside that log during generation and after `aria-busy` clears. Record the real chat request status/stream completion. Compare `.chat-message-text` content, excluding the Relay label: article `innerText` and Playwright text-content assertions normalize line breaks differently. Without provider configuration, capture the visible error as an error-path result and mark successful generation failed/blocked.
- **Stop.** Send a longer prompt, require more than 40 characters in `.chat-message-assistant .chat-message-text`, capture that partial reply, then click `page.getByRole('button', {name:'Stop', exact:true})`. An empty assistant article is not evidence of partial output. Capture the action and resulting idle state; poll the read-only chat API for a nonempty persisted assistant message (up to 30 seconds), then reload to confirm the saved partial reply rather than only transient browser text.
- **Reopen.** Save `page.url()`, reload and require the same user text and reply. Return to Home and use its rendered recent-chat link to reopen the same ID. Independently record the read-only conversation response from `/api/chats/:id` with the selected workspace **name** query (URL-encoded; not the identity workspace UUID), excluding unrelated history.
- **Other composers.** Repeat the fill/send sequence from Home and any rendered Studio Relay composer. Record each entry separately; a new-chat proof does not certify the Home or Studio entry.

## Gotchas

- The anonymous generator proof does not exercise this feature.
- No default workspace or chat history is seeded; no OpenAI key is inherited by the launcher. Model failures do not count as successful replies.
- `/home/planning/:id` is a different planning conversation surface, not a Relay chat ID.
- Server state is authoritative; localStorage injection or a screenshot of echoed user text cannot prove persistence or generation.
- Sending requests may incur provider usage when deliberately enabled. Record the actual boundary used, and do not add mocks inside the composer or chat storage.

- The current Studio catalog has a creative builder, not a Relay composer. Studio Relay submission is unavailable on this checkout; do not invent or certify that entry point. The main sidebar entry is `Start a chat with Relay`, while existing chat headers use `New chat`.
