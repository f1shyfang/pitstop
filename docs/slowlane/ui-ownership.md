# Cloud UI ownership

Root integrates isolated branches and re-reviews merged behavior. Each lane may alter only its assigned function regions; extract domain-owned client components where useful. Preserve unrelated code and the existing visual design.

## identity

app.tsx Slowlane shell only (workspace/user selector/provider/context and auth), settings.tsx Account/Workspaces/Members/Activity/Language/Notifications, identity preferences; shared client fetch/context and API foundation. Leave Home/Composer/Thread to planning, sidebar credits to billing, other domain settings untouched.
+
## brand

brand.tsx Brand routing/Profile/Rules/Products only. Leave Competitors to intelligence and MediaUpload to creative. You may extract your owned UI into modules/brand/client/ and add thin imports to preserve design.
+
## intelligence

brand.tsx initialCompetitors/Competitors only; extras.tsx Radar branch only. Leave Analytics to performance and support/referrals sections to their owners. Extract modules/intelligence/client components where practical.
+
## planning

strategy.tsx Strategy/Planner and campaign pages; app.tsx Home/Composer/Thread/PaceDial only (preserve identity shell, billing credit indicator); settings.tsx Agent/PostChoices/PostLabels. Leave strategy.tsx Calendar to publishing; leave Home performance summary integration through a prop/import to performance's component.
+
## creative

studio.tsx Studio/Catalog/Library/PostDetail/Builder/Influencers and associated components; brand.tsx MediaUpload only. Publishing controls in PostDetail should consume Publishing client/API contracts, with a small domain-owned integration adapter after its contract arrives. Do not alter Brand profile/competitors.
+
## publishing

strategy.tsx Calendar only; settings.tsx Integrations social/website connections only (ad-account subsection belongs advertising). Build domain-owned publishing/scheduling client components imported by creative's library detail later.
+
## advertising

settings.tsx Integrations ad-account branch only. Add domain-owned paid campaign management components and a thin link/entry to existing integration view; coordinate additive Studio placement UI via own component contract, no whole-file replacement.
+
## performance

extras.tsx Analytics branch only; build modules/performance/client/HomeSummary component for planning to import in app.tsx Home (do not edit Home yourself). Website attribution/consent settings component can be exposed to publishing's integrations section via import.
+
## billing

settings.tsx Billing/Api entitlement copy only, app.tsx sidebar credit/plan indicators only, extras.tsx referrals branch only. Build modules/billing/client hooks/components and preserve identity shell and planning Home. Provide entitlements and credit contracts to creative/provisioning/performance.
+
## provisioning

settings.tsx Warmed only, preferably extract domain-owned client UI with thin import. Connected-account integration is through Publishing contract, never rewrite Integrations function.

