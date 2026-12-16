/** External DRAFT verification transport. It is not imported by application code.
 * This returns controlled provider HTTP only; it creates no Actor, grant,
 * approval, receipt, job, reservation or provider-readiness assertion. */
export const fixtureMeta = Object.freeze({
  appId: "123456",
  appSecret: "slowlane-browser-controlled-meta-secret",
  version: "v27.0",
  code: "slowlane-browser-owned-code",
  userToken: "slowlane-browser-controlled-user-token",
  pageToken: "slowlane-browser-controlled-page-token",
  userId: "987654321",
  pageId: "123456789",
  professionalId: "17840000000000001",
  hashtagId: "17890000000000001",
  scopes: Object.freeze([
    "instagram_basic",
    "instagram_content_publish",
    "pages_show_list",
    "pages_read_engagement",
    "ads_read",
  ]),
});
function deny(reason) {
  throw new Error(`controlled_meta_denied:${reason}`);
}
/** Null delegates NON-Meta traffic to the existing guarded real transport.
 * Every Meta request is either served by the declared read/code exchange or
 * rejected. No post initialization/publication endpoint is implemented. */
export function controlledMetaResponse(input, init = {}, { origin } = {}) {
  const url = new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
  );
  const metaHost =
    url.hostname === "facebook.com" ||
    url.hostname.endsWith(".facebook.com") ||
    url.hostname === "instagram.com" ||
    url.hostname.endsWith(".instagram.com");
  if (!metaHost) return null;
  if (
    url.origin !== "https://graph.facebook.com" ||
    url.username ||
    url.password ||
    url.hash
  )
    deny("origin");
  const method = (
    init.method ?? (input instanceof Request ? input.method : "GET")
  ).toUpperCase();
  if (method !== "GET") deny("method");
  if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const expectedOrigin = new URL(origin);
  if (
    !["127.0.0.1", "localhost"].includes(expectedOrigin.hostname) ||
    expectedOrigin.protocol !== "http:"
  )
    deny("owned_app_origin");
  if (url.pathname === `/${fixtureMeta.version}/oauth/access_token`) {
    const callback = new URL(
      url.searchParams.get("redirect_uri") ?? "about:blank",
    );
    if (
      url.searchParams.get("client_id") !== fixtureMeta.appId ||
      url.searchParams.get("client_secret") !== fixtureMeta.appSecret ||
      url.searchParams.get("code") !== fixtureMeta.code ||
      callback.origin !== expectedOrigin.origin ||
      callback.pathname !== "/api/publishing/connections/instagram/callback"
    )
      deny("code_exchange_binding");
    return Response.json({
      access_token: fixtureMeta.userToken,
      expires_in: 3600,
    });
  }
  const headers = new Headers(
    input instanceof Request ? input.headers : undefined,
  );
  new Headers(init.headers).forEach((value, key) => {
    headers.set(key, value);
  });
  if (headers.get("authorization") !== `Bearer ${fixtureMeta.userToken}`)
    deny("retained_user_bearer");
  switch (url.pathname) {
    case `/${fixtureMeta.version}/me`:
      return Response.json({ id: fixtureMeta.userId });
    case `/${fixtureMeta.version}/me/permissions`:
      return Response.json({
        data: fixtureMeta.scopes.map((permission) => ({
          permission,
          status: "granted",
        })),
      });
    case `/${fixtureMeta.version}/me/accounts`:
      if (url.searchParams.has("after")) deny("unexpected_page_cursor");
      return Response.json({
        data: [
          {
            id: fixtureMeta.pageId,
            name: "Controlled browser Page",
            access_token: fixtureMeta.pageToken,
            tasks: ["ANALYZE", "CREATE_CONTENT"],
            instagram_business_account: {
              id: fixtureMeta.professionalId,
              username: "controlled_browser",
            },
          },
        ],
      });
    case `/${fixtureMeta.version}/${fixtureMeta.professionalId}/content_publishing_limit`:
      return Response.json({
        data: [
          {
            quota_usage: 0,
            config: { quota_total: 100, quota_duration: 86400 },
          },
        ],
      });
    case `/${fixtureMeta.version}/ig_hashtag_search`:
      if (
        url.searchParams.get("user_id") !== fixtureMeta.professionalId ||
        url.searchParams.get("q") !== "existing"
      )
        deny("existing_caption_tag");
      return Response.json({ data: [{ id: fixtureMeta.hashtagId }] });
    case `/${fixtureMeta.version}/${fixtureMeta.hashtagId}/top_media`:
      if (
        url.searchParams.get("user_id") !== fixtureMeta.professionalId ||
        url.searchParams.get("fields") !== "id" ||
        url.searchParams.get("limit") !== "50"
      )
        deny("review_only_top_media");
      return Response.json({ data: [] });
    default:
      deny("undeclared_path");
  }
}
