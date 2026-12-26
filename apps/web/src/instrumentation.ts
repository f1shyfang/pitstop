// Each Next server process installs only stateless factories. Configuration,
// workspace authority and model evidence are evaluated on every request.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const [
    { registerSocialRetrieval },
    { createSocialRetrieval },
    { registerSocialCleanup },
    { purgeSocialPartials },
  ] = await Promise.all([
    import("@/modules/creative/social-posts/infrastructure/runtime"),
    import("@/modules/creative/social-posts/application/rag-preparation"),
    import("@/modules/creative/social-posts/infrastructure/social-worker"),
    import("@/modules/creative/social-posts/infrastructure/social-cleanup"),
  ]);
  registerSocialRetrieval(createSocialRetrieval);
  registerSocialCleanup(purgeSocialPartials);
}
