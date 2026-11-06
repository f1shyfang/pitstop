# Deployed Slowlane authentication verification

Target: https://slowlane-zeta.vercel.app
Date: 25 October 2026 (Australia/Sydney)
Source commit: 61486fb
Browser: Codex in-app browser, dedicated test tab
Clerk instance: development (the deployed UI explicitly displays Development mode).

Used a unique disposable +clerk_test@example.com identity, generated password held only in the browser-tool session, and Clerk’s documented test OTP. No real verification email was sent. The created organization was named Slowlane E2E Test. Existing accounts and workspace browser storage were not modified.

## Results

| Case | Outcome | Evidence |
| --- | --- | --- |
| Empty sign-up required fields | Pass | Browser required-field validation focuses email |
| Incorrect verification code | Pass | Clerk shows Incorrect code |
| Email/password sign-up | Pass | Email verified; required organization created; redirected to /; Backend API confirmed verified email and active session |
| Incorrect password | Pass | Clerk shows Password is incorrect. Try again, or use another method. |
| Existing account sign-in | Pass | Correct credentials redirected to /, including recovery after incorrect password |
| Session persistence | Pass | Reload preserves session; /sign-in redirects an authenticated user to / |
| App sign-out | Fail | Sidebar action only opens a placeholder modal; no Clerk signOut call exists |
| Signed-out dashboard access | Fail for an authenticated app | After revoking the test session, /home still renders; /sign-in simultaneously presents the signed-out form. Proxy does not call auth.protect |
| Account/workspace integration | Fail for an authenticated app | New test account and organization still see Michael and existing browser-stored CEUSUNSW workspace; UI does not bind profile or workspace to Clerk identity |
| Google OAuth | Skipped | External user identity/consent not exercised |
| LinkedIn OAuth | Skipped | External user identity/consent not exercised |
| X/Twitter OAuth | Skipped | External user identity/consent not exercised |

6 passed, 3 integration gaps, 3 skipped. Email/password authentication itself completes end to end, but the application is not yet a complete authenticated workspace.

## Evidence

Screenshots under apps/web/.impeccable/review/:
- auth-signup-success.png
- auth-signin-success.png
- auth-invalid-password.png
- auth-signout-placeholder.png
- auth-anonymous-home.png

No application fixes or deployments were performed in this verification. Test session revocation used Clerk Backend API to isolate a fresh sign-in after discovering the app sign-out placeholder.

Reference: https://clerk.com/docs/guides/development/testing/test-emails-and-phones

Cleanup completed: removed only the newly created test organization and disposable test user; all test sessions ended. No test password or authentication token was written to the repository.
