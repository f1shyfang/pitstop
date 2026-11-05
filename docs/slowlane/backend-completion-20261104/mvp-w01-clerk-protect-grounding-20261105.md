# W01 Clerk Protect grounding

Verdict: **Grounded for a narrowly bound Protect probe observation classification.** The supplied run04 pathname fingerprint exactly matches the POST endpoint derived from the current owned TEST instance's configured Protect bootstrap and the observed CID. This supports reviewing a caller amendment; it does not convert run04 to PASS, authorize fresh effects, prove fraud-check success, or justify a generic Protect-domain/204 waiver.

## Read-only work and limits

Root initially authorized installed/public source research, then explicitly authorized GET of the exact configured TEST public environment, and finally GET of its exact config-anchored bootstrap text with the observed CID. No browser/app/DB/process-control action, signup/session request, Protect POST, configuration mutation, script execution or helper/source edit occurred. Only private `/tmp` evidence and this report were written.

Current environment and bootstrap cannot prove which exact config/CDN bytes past run04 loaded. Run04 had no retained loader/environment artifact. The exact path and origin match gives concrete current-source attribution for its diagnostic tuple; the past loaded-version/config observation gap remains. A future authorized run must bind its own observed loader/config before treating probe traffic as recognized.

## Installed and official source

Installed `@clerk/nextjs` 7.9.19 `dist/esm/server/content-security-policy.js:3–4` includes the Protect domain family. Installed `@clerk/shared` 4.41.0 `dist/types/protectConfig.d.ts:5–12,15–48,55–60` specifies server environment loader entries and cid/pid/rid/sdkver interpolation. Its `loadClerkJsScript.js:130–138` and `versionSelector.js:15` show runtime ClerkJS loading with installed default version6.40.0; that default is not a measurement of run04's browser version.

[Official CSP guidance](https://clerk.com/docs/guides/secure/best-practices/csp-headers) identifies these as fraud/abuse resources and includes script, frame and connection permissions. CSP permission establishes resource purpose, not ownership of a particular request. [Official Device Intelligence guidance](https://clerk.com/docs/guides/protect/protections/require-device-intelligence) describes security checks run in the browser whose verified results can be required at signup creation. This traffic is not optional telemetry. No security/automation controls should be disabled.

Official SDK sources were pinned to `700f37569453d3b21c773bbb3ffc05d8035fc776`:

- [protect.ts](https://github.com/clerk/javascript/blob/700f37569453d3b21c773bbb3ffc05d8035fc776/packages/clerk-js/src/core/protect.ts), lines24–44,48–79,93–118: server-provided loader application and interpolation. SHA256 `95b13dcf6d65a6afb22f044e0643002bf1b666d90a45eb5d309c532017864c4d`.
- [protectSession.ts](https://github.com/clerk/javascript/blob/700f37569453d3b21c773bbb3ffc05d8035fc776/packages/clerk-js/src/core/protectSession.ts), lines55–68,129–168,214–224,544–547: CID grammar, random persisted client/acquisition IDs and sdkver substitution from package version. SHA256 `39d88b8cef46a7eb7c97b51c261e6b8e39719ec3199bda92cd9684af27b55432`.
- [Environment.ts](https://github.com/clerk/javascript/blob/700f37569453d3b21c773bbb3ffc05d8035fc776/packages/clerk-js/src/core/resources/Environment.ts), lines24,44–64: environment GET and protect_config mapping. [fapiClient.ts](https://github.com/clerk/javascript/blob/700f37569453d3b21c773bbb3ffc05d8035fc776/packages/clerk-js/src/core/fapiClient.ts), lines187,209–215, builds the default v1 path at the exact configured development frontend. [ProtectConfig.ts](https://github.com/clerk/javascript/blob/700f37569453d3b21c773bbb3ffc05d8035fc776/packages/clerk-js/src/core/resources/ProtectConfig.ts), lines21–29, preserves server loaders.

The observed host's `1-<26 base32>-<26 base32>` component matches CID, which is client/run correlation, **not TEST instance identity**. Domain suffix or CID shape alone is insufficient.

## Authorized config and static-source evidence

Used the reviewed `/tmp/mvp-workspace-response-loss-browser-20261105/e2e-tools/scripts/env.mjs` explicit-file adapter. It reads only the two Clerk keys from the approved existing env file. Both were checked TEST; only the publishable key was decoded locally to establish the exact frontend. Neither key was printed or transmitted. Public GETs omitted credentials/cookies, sent no secret-key headers and prohibited redirects.

Two GETs to the exact frontend `/v1/environment` returned200. The first local assertion expected an object tag that this response did not carry and rejected before retention; no raw response was output. The second accepted the actual protect_config-containing object and retained only necessary private fields in `/tmp/mvp-w01-clerk-protect-current-config-20261105.json` mode0600. One head/script loader points at `https://cdn.protect.clerk.com/<owned-instance>/c/{cid}/bootstrap.js?v={sdkver}`. This anchors the current instance ID to the owned TEST configuration rather than trusting an arbitrary ins_-shaped string.

Under root's extended authorization, fetched only that exact asset as text, interpolating the supplied observed CID and installed default sdkver6.40.0. HTTP200 JavaScript,45,260 bytes; no code executed. Retained source mode0600: `/tmp/mvp-w01-clerk-protect-bootstrap-source-20261105.js`, SHA256 `a41d5bb8031026374e5bd93f2e16649b54a6714c5c58e11623cba3717163805c`. Adjacent `.json` privately records URL/version/time/status/hash. Bootstrap responses include per-run configuration; this hash attests these fetched bytes, not immutable past04 bytes. Never publish its full content or embedded security material.

The source defines:

- probe URL: `https://<observed-cid>-p.client.protect.clerk.com/<owned-instance>/probe`;
- report URL p.r: `https://<observed-cid>-p.client.protect.clerk.com/<owned-instance>/c/<observed-cid>/probe`.

Its report function uses actual fetch of p.r, POST, credentials omitted, CORS, a text payload and optional keepalive. It also has unload beacon delivery to p.r. No additional asset GET was needed. Static fetch promise resolution is not application signup/Protect success evidence.

Offline SHA256 of the second pathname is **exactly `27eeead37333902673c924ba7512505a6a04632c6e414989504cd3c8dc3b76d1`**, matching root's actual run04 diagnostic. Its origin also equals the supplied observed origin. The first probe path hashes differently. Exact URLs/instance/CID derivation are private in `/tmp/mvp-w01-clerk-protect-path-match-20261105.json` mode0600. Earlier generic/instance candidate lists did not match and were superseded by this actual source-derived endpoint; no guessed endpoint was invoked.

## Narrow amendment constraints

A reviewed classifier can recognize this **observed Protect report**, separately from app mutations and authentication outcomes, only when all apply:

1. Exact configured TEST frontend/instance anchoring and a predeclared owned context/page. Capture the fresh environment/loader or an independently pinned equivalent before classification; bind each current loader's actual observed CID, rather than reuse run04's value across A/B or later runs.
2. Exact source-derived HTTPS origin and POST pathname for that instance/CID, no userinfo, no alternate/nondefault port, no extra labels or path components. Compute the expected pathname digest locally if retaining only hashes. A broad *.protect.clerk.com match, arbitrary ins_ segment or CID-shaped hostname is insufficient. Unrecognized loader/config/protocol changes fail closed.
3. Real response plus requestfinished with the expected successful transport (the observed case is204). Missing response, failed/aborted transport or nonmatching endpoint remain unknown; do not fabricate settlement or clear a prior unknown. Keep existing5xx/observer-loss/unsupported-surface/overflow gates. No request interception, response fabrication, credential widening or replay of security requests.
4. Independent real signup/session/UI ownership and final stopped zero-state evidence still decide the W01 journey. A finished204 says the report transport completed, not that Clerk accepted a signup, verified a device or completed a challenge. Security denial/challenge must follow the actual SDK/widget flow. Preserve the failure of every original run.

Pure tests should exercise wrong instance, wrong CID/digest, lookalikes, alternate scheme/port/method, extra labels/path, userinfo, missing response, failed transport and a denial outcome despite a completed probe. Fresh accepted-run evidence must include sanitized loader/instance/CID binding metadata plus the actual observed report transport. Retain no raw query, payload, token, headers or full bootstrap/config in public summaries.

No helper change or fresh browser execution was performed by this grounding task. Root retains the next amendment review and run gates.
