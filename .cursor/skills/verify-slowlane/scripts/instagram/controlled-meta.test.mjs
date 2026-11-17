import assert from "node:assert/strict";
import { test } from "node:test";
import {
  controlledMetaResponse,
  fixtureMeta as f,
} from "./controlled-meta.mjs";

const options = { origin: "http://127.0.0.1:54321" };
const init = { headers: { authorization: `Bearer ${f.userToken}` } };
const url = (p) => `https://graph.facebook.com/${f.version}/${p}`;
test("delegates unrelated real authentication traffic without a provider fixture response", () => {
  assert.equal(
    controlledMetaResponse("https://api.clerk.com/v1/users", {}, options),
    null,
  );
});
test("only exchanges the exact controlled code at the owned callback", async () => {
  const q = new URLSearchParams({
    client_id: f.appId,
    client_secret: f.appSecret,
    code: f.code,
    redirect_uri:
      options.origin + "/api/publishing/connections/instagram/callback",
  });
  assert.deepEqual(
    await controlledMetaResponse(
      url("oauth/access_token?" + q),
      {},
      options,
    ).json(),
    { access_token: f.userToken, expires_in: 3600 },
  );
  q.set("redirect_uri", "https://foreign.example/callback");
  assert.throws(
    () => controlledMetaResponse(url("oauth/access_token?" + q), {}, options),
    /code_exchange_binding/,
  );
});
test("retains controlled User and Page separation and the exact Page/professional pair", async () => {
  const body = await controlledMetaResponse(
    url("me/accounts"),
    init,
    options,
  ).json();
  assert.equal(body.data[0].id, f.pageId);
  assert.equal(body.data[0].instagram_business_account.id, f.professionalId);
  assert.equal(body.data[0].access_token, f.pageToken);
  assert.throws(
    () =>
      controlledMetaResponse(
        url("me/accounts"),
        { headers: { authorization: `Bearer ${f.pageToken}` } },
        options,
      ),
    /retained_user_bearer/,
  );
});
test("declares remote quota separately and never supplies a public post fact", async () => {
  const quota = await controlledMetaResponse(
    url(f.professionalId + "/content_publishing_limit"),
    init,
    options,
  ).json();
  assert.equal(quota.data[0].config.quota_total, 100);
  const top = await controlledMetaResponse(
    url(
      f.hashtagId +
        "/top_media?" +
        new URLSearchParams({
          user_id: f.professionalId,
          fields: "id",
          limit: "50",
        }),
    ),
    init,
    options,
  ).json();
  assert.deepEqual(top, { data: [] });
});
test("requires a selected existing caption tag and rejects any mutation/publication path", () => {
  assert.throws(
    () =>
      controlledMetaResponse(
        url(
          "ig_hashtag_search?" +
            new URLSearchParams({ user_id: f.professionalId, q: "inserted" }),
        ),
        init,
        options,
      ),
    /existing_caption_tag/,
  );
  for (const path of [
    f.professionalId + "/media",
    f.professionalId + "/media_publish",
  ])
    assert.throws(
      () =>
        controlledMetaResponse(url(path), { ...init, method: "POST" }, options),
      /method/,
    );
  assert.throws(
    () =>
      controlledMetaResponse(url(f.professionalId + "/media"), init, options),
    /undeclared_path/,
  );
  assert.throws(
    () =>
      controlledMetaResponse(
        "https://www.facebook.com/v27.0/dialog/oauth",
        {},
        options,
      ),
    /origin/,
  );
  assert.throws(
    () =>
      controlledMetaResponse(
        "http://graph.facebook.com/v27.0/me",
        init,
        options,
      ),
    /origin/,
  );
});
