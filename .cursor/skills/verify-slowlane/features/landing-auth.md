# Landing and auth navigation

Visitors can learn what Slowlane does, choose sign-in or registration, and are directed to sign-in when opening a protected workspace URL anonymously.

## Sub-features

- `landing-sign-in`: both existing-account links reach a usable auth form.
- `landing-sign-up`: both registration links reach a usable auth form with the Relay console redirect in their href.
- `home-protected`: an anonymous `/home` request redirects to sign-in.

## How to get to it (user POV)

- Open `/`; header links are `Log in` and `Get started`.
- Hero links are `I already have an account` and `Start with Relay`.
- Open a saved `/home` URL while signed out.

## Driving it with Playwright

Preconditions: healthy isolated instance, fresh anonymous browser context, local-development Clerk configuration and access to Clerk's frontend.

- **Baseline.** `await page.goto(baseURL)`; require `page.getByRole('heading', {name:'Make room for the work that moves you forward.', exact:true})` visible. Capture before action.
- **Each sign-in entry.** From `/`, click `page.getByRole('link', {name:'Log in', exact:true})`; repeat from `/` with `I already have an account`. Require `/sign-in` and `page.getByRole('textbox').first()` visible.
- **Each registration entry.** From `/`, click `Get started`; repeat with `Start with Relay`. Both hrefs must be `/sign-up?redirect_url=%2Fhome%2Fnew`; require `/sign-up` and a visible auth textbox. Do not submit registration in this navigation journey.
- **Protected entry.** `await page.goto(baseURL + '/home')`; require `/sign-in` and a visible auth textbox.
- **Automated proof.** `node .cursor/skills/verify-slowlane/scripts/landing.mjs "$RUN_DIR/run.json"`; require `result.json` status `passed`, action records for every entry point, and before/after screenshots plus ARIA snapshots. See SKILL.md for Playwright runtime setup.

## Gotchas

- After OAuth, the default destination is `/home/new`. A signed-in user without a workspace sees the workspace creation form there. Submit a workspace name, wait for identity bootstrap and selection to finish, then require the `What should we work on?` heading and `Message Relay` textbox at the same URL. A failed creation must keep setup visible with the error. This authenticated journey requires a designated test account; the anonymous helper does not prove it.

- `/` is a public landing page, not the authenticated Home fixture described in old docs.
- A correct href alone does not prove usable auth: require the Clerk form to render.
- This journey verifies navigation and access control, not successful login, signup, logout or invitation acceptance. Those need designated test-account credentials and separate evidence.
- Clerk/network configuration failures must fail the journey. Do not mock the auth widget to make it pass.
