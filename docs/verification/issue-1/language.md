# Settings-S02 · Workspace writing language

**Partial verification for [#368](https://github.com/f1shyfang/pitstop/issues/368) under [#1](https://github.com/f1shyfang/pitstop/issues/1).**
All 16 settings persisted. Studio saved four workspace defaults and required an
explicit override for the other 12. Two observations remain open on the
signed-in path. The video format could not request a language-aware quote,
and neither chat path produced an admitted Relay prompt.

## Scope and setup

Tested [`8ac98ccb0cfd1410663ddaf753bd45352c365cc8`](https://github.com/f1shyfang/pitstop/commit/8ac98ccb0cfd1410663ddaf753bd45352c365cc8)
on 28 December 2026. The default verify-slowlane launch used an isolated
PostgreSQL cluster and Next.js development server. Doctor returned
`ready-public` with Node 24.22.1, 52 migrations and zero workspaces.
A private Playwright driver used the repository's real development Clerk
sign-in flow in Chromium. The app's bootstrap returned 200 with the expected
actor and empty workspace list. In Settings → Workspaces the same user created
A and B (both HTTP 200). The workspaces GET confirmed ownership of both.

All writes used UI controls. Independent checks used authenticated GETs and
read-only SQL against the run database. No provider, producer fixture or worker
profile was enabled. No generation approval, external delivery or spend occurred.

## Settings and Studio

A started at English v1. For each row, select the language in Settings →
Language. Each PATCH sent the preceding workspace version and returned 200.
After reload the selector, preferences GET and `identity_workspace_preferences`
agreed on the language and version. In Studio → Slideshow, enter a unique title
and script, leave **Script language** at **Workspace default at save**, then
choose **Save draft**.

| Setting in A | Version | First save | Explicit retry | Script and variant |
| --- | ---: | ---: | --- | --- |
| Spanish | 2 | 201 | — | workspace · es · v2 |
| French | 3 | 201 | — | workspace · fr · v3 |
| German | 4 | 201 | — | workspace · de · v4 |
| English | 5 | 201 | — | workspace · en · v5 |
| Arabic | 6 | 400 | Spanish · 201 | explicit · es |
| Chinese | 7 | 400 | French · 201 | explicit · fr |
| Dutch | 8 | 400 | German · 201 | explicit · de |
| Hindi | 9 | 400 | English · 201 | explicit · en |
| Indonesian | 10 | 400 | Spanish · 201 | explicit · es |
| Italian | 11 | 400 | French · 201 | explicit · fr |
| Japanese | 12 | 400 | German · 201 | explicit · de |
| Korean | 13 | 400 | English · 201 | explicit · en |
| Portuguese | 14 | 400 | Spanish · 201 | explicit · es |
| Thai | 15 | 400 | French · 201 | explicit · fr |
| Turkish | 16 | 400 | German · 201 | explicit · de |
| Vietnamese | 17 | 400 | English · 201 | explicit · en |

Every 400 showed the unsupported-language warning and preserved both inputs.
Counts of creatives, variants and scripts stayed unchanged. The selector offered
only the workspace default and English, Spanish, French and German. Choosing
the indicated override and saving again created one draft without changing
the workspace preference. Each successful response matched Studio's saved
language label. The variants GET confirmed the submitted text, script ID,
language code and both `writingLanguage` objects. SQL joined
`creative_variants.script_revision_id` to `creative_scripts.id` within the same
workspace and creative. The script language, script body and variant draft input
agreed on the mapping above. Explicit choices carried no workspace version.

## Switch and historical readback

Restoring Spanish in A returned 200 and advanced v17 to v18. After sidebar
selection and reload, B still showed English v1 in the UI, GET and SQL.
B held no creatives, variants or scripts. Reading A's first creative's
variants through B returned 404 `NOT_FOUND` with no data. Switching back and
reloading restored Spanish v18 in A. A separate Clerk sign-in for the same
user in a fresh browser context confirmed a distinct session and the same
selector and GET values.

After a Library reload, searching each title found all 16 drafts. Repeating
the GET and SQL comparisons for every saved pair confirmed the original
provenance, including Spanish v2. The last card opened with its saved title.

## Quote and Relay boundaries at Spanish v18

- **AI Studio Videos.** The capabilities GET returned `ai:video` with
  `available: false`, empty models and empty options. Studio reported that
  video generation was unconfigured. There was no language selector.
  Saving a prompt-only video draft returned 201. The variants GET before and
  after reload had neither writing-language metadata nor a language option.
  **Get current quote** remained disabled. No quote or job POST occurred.
  An eligible video configuration exposing the language option is still needed
  to observe the actual quote request.
- **Home and New chat.** In each Message Guido composer, submitting a text
  request created a chat (201). Both `POST /api/chat` requests carried the
  selected workspace name, chat ID, version, trigger and message. Neither
  payload included a language. Both returned 503 and showed the unconfigured
  chat alert. The workspace-scoped history GET returned v2 with only the
  submitted user message, which survived reload. No model prompt was observed.
- **New workspace chat.** Thread creation returned 200. Sending a general
  message posted text and intent and returned 202. SQL found a matching
  `planning_requests` row in state `unavailable` with `RUNNER_UNAVAILABLE`,
  input keys `intent` and `messageId`, and no Pilot operation ID. The UI
  showed that status and a “signal is aborted without reason” alert before
  and after reload. No Pilot prompt was stored.
- **Separate read-only diagnostic.** Using the saved workspace-chat text,
  a diagnostic system instruction and empty history and context, the
  unchanged `readPilotRelayWritingLanguage` and `renderPilotRelayPrompt`
  helpers read Spanish v18 for A and English v1 for B. The rendered instruction
  for A was “Write your response in Spanish.” The helper that checks for preference changes accepted
  A's prompt and rejected B's against A. This isolates preference reading
  and serialization. Actual request admission remains unverified.

Final SQL counts in A were 17 creatives, 17 variants and 16 scripts.
Both workspaces had zero creative quotes, creative jobs, Pilot Relay operations
and Pilot Relay effects. The final Settings reload still showed Spanish v18.

## Remaining acceptance for #368

Keep #368 open after merging this report. The signed-in observations apply
only to the application revision above. Two checks still need evidence from
a configured, isolated run without dispatching work.

- **Quote.** With an eligible video model that offers a language option,
  inspect the actual quote request and compare its language with the saved
  workspace preference. Stop before generation approval. The prompt-only
  draft did not exercise quoting.
- **Relay.** With the runner available, inspect the language instruction in
  the actual admitted request for the selected workspace before dispatch.
  Compare it with the preference read back for that workspace and version.
  The 202 response recorded an unavailable request, and the separate helper
  rendered a diagnostic prompt only.

## Reproduction and cleanup

`pnpm install --frozen-lockfile` passed with pnpm 12.14.0.
`pnpm --filter @repo/web exec vitest run src/components/fastlane/settings-preferences-recovery.test.tsx`
passed all 16 tests. The additional Studio builder and Pilot Relay contract
suites passed all 29 tests. Their controlled quote transport and prompt inputs
provide regression coverage only.

Two earlier isolated attempts stopped at a Playwright label lookup and a 401
on the German variants GET, respectively. The final fresh run used the
combobox role and accessible name. It completed without a 401, a read retry
or a browser page error. Raw screenshots, ARIA snapshots, network statuses,
action records and cleanup receipts remain outside Git.

For all three runs the driver closed its browser, ran exact-owned Clerk cleanup
(organization if provisioned, then user), then the launcher stopped its Next.js
process group and PostgreSQL cluster. Each manifest recorded cleanup, each
disposable directory was absent, and Doctor and result records survived.
