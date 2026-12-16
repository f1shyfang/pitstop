import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";

async function observeFailedCopy({ root, state, workspaceId, mediaId }) {
  const postgres = createRequire(path.join(root, "apps/web/package.json"))(
    "postgres",
  );
  const db = postgres(state.database, {
    max: 1,
    prepare: false,
    connection: { default_transaction_read_only: true },
  });
  try {
    const [identity] =
      await db`SELECT current_setting('data_directory') AS directory,current_setting('server_version_num') AS version,current_database() AS name,current_user AS role,host(inet_server_addr()) AS address,inet_server_port() AS port,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`;
    assert.deepEqual(
      identity,
      state.controlled_meta_transport.postgres_identity,
    );
    const preparations =
      await db`SELECT id,state,source_kind,normalized_bytes::text,technical_facts IS NOT NULL AS has_technical_facts,output_media_id FROM creative_instagram_copy_preparations WHERE workspace_id=${workspaceId}::uuid AND source_media_id=${mediaId}::uuid ORDER BY created_at`;
    const media =
      await db`SELECT id,status,upload_state,quota_state,mime,byte_size::text,width,height FROM creative_media WHERE workspace_id=${workspaceId}::uuid AND (id=${mediaId}::uuid OR id IN (SELECT output_media_id FROM creative_instagram_copy_preparations WHERE workspace_id=${workspaceId}::uuid AND source_media_id=${mediaId}::uuid)) ORDER BY id`;
    return { identity, preparations, media };
  } finally {
    await db.end();
  }
}

/** Real UI mutations only; provider bytes/Meta HTTP remain controlled externally. */
export async function verifyInstagramCompatibleScheduling({
  page,
  expect,
  state,
  producer,
  workspaceId,
  campaignURL,
  api,
  action,
  capture,
  saveRead,
  root,
}) {
  assert(
    state.controlled_meta_transport?.enabled === true &&
      state.controlled_meta_transport.forbids_publication === true,
  );
  assert(state.publishing_factory_scope?.worker_started === false);
  assert(producer?.accountId && producer.mediaId && producer.generationJobId);
  const campaignId = new URL(campaignURL).pathname.split("/").pop();
  const campaign = await api(`/api/planning/campaigns/${campaignId}`);
  expect(campaign.state).toBe("approved");
  await page.goto(`${state.url}/studio/library`);
  await page.getByRole("button", { name: new RegExp(producer.title) }).click();
  await action("Open Instagram schedule", () =>
    page.getByRole("button", { name: "Schedule post", exact: true }).click(),
  );
  const modal = page.getByRole("dialog", {
    name: "Schedule post",
    exact: true,
  });
  await modal
    .getByRole("combobox", { name: "Ready video", exact: true })
    .selectOption(producer.mediaId);
  await modal
    .getByRole("combobox", { name: "Publishing account", exact: true })
    .selectOption(producer.accountId);
  await modal
    .getByRole("combobox", { name: "Publishing mode", exact: true })
    .selectOption("instagram_reels");
  await modal
    .getByRole("combobox", {
      name: "Approved campaign (required)",
      exact: true,
    })
    .selectOption(campaignId);
  const caption = modal.getByRole("textbox", { name: "Caption", exact: true });
  await expect(caption).toHaveAttribute("readonly", "");
  const approvedCaption = await caption.inputValue();
  expect(approvedCaption).toContain("#existing");
  await modal
    .getByRole("combobox", {
      name: "Existing approved caption hashtag",
      exact: true,
    })
    .selectOption("#existing");
  const copy = modal.getByRole("region", { name: "Instagram compatible copy" });
  const prepareReply = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname ===
        `/api/workspaces/${workspaceId}/creative/media/${producer.mediaId}/instagram-copy`,
    { timeout: 90_000 },
  );
  await action("Prepare a NEW Instagram compatible copy", () =>
    copy
      .getByRole("button", { name: "Prepare new Instagram copy", exact: true })
      .click(),
  );
  const preparedResponse = await prepareReply;
  const prepareBody = await preparedResponse.json();
  await saveRead("instagram-copy-prepare-response", {
    status: preparedResponse.status(),
    body: prepareBody,
  });
  if (preparedResponse.status() !== 200) {
    await saveRead(
      "instagram-failed-copy-database-state",
      await observeFailedCopy({
        root,
        state,
        workspaceId,
        mediaId: producer.mediaId,
      }),
    );
  }
  expect(preparedResponse.status()).toBe(200);
  const prepared = prepareBody.data;
  expect(prepared.state).toBe("ready");
  expect(prepared.media.id).not.toBe(producer.mediaId);
  await saveRead("instagram-new-copy-prepared", prepared);
  const video = copy.getByLabel("New Instagram copy", { exact: true });
  await expect(video).toBeVisible();
  await expect
    .poll(
      () =>
        video.evaluate((v) => ({
          ready: v.readyState,
          width: v.videoWidth,
          height: v.videoHeight,
          duration: v.duration,
        })),
      { timeout: 30_000 },
    )
    .toMatchObject({ width: 720, height: 1280 });
  await video.focus();
  await video.press("Space");
  await expect
    .poll(() => video.evaluate((v) => !v.paused && v.currentTime > 0), {
      timeout: 15_000,
    })
    .toBe(true);
  await saveRead(
    "instagram-new-copy-playback",
    await video.evaluate((v) => ({
      width: v.videoWidth,
      height: v.videoHeight,
      duration: v.duration,
      currentTime: v.currentTime,
      paused: v.paused,
      readyState: v.readyState,
    })),
  );
  const approve = copy.getByRole("button", {
    name: "Approve and select new copy",
    exact: true,
  });
  await expect(approve).toBeDisabled();
  await copy
    .getByRole("checkbox", {
      name: /I reviewed this new video and its caption and approve this exact copy for Instagram/,
    })
    .check();
  const approvalReply = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname ===
        `/api/workspaces/${workspaceId}/creative/media/${prepared.media.id}/instagram-copy/approval`,
  );
  await action("Explicitly approve the new copy and original caption", () =>
    approve.click(),
  );
  const approvalResponse = await approvalReply;
  const approvalBody = await approvalResponse.json();
  await saveRead("instagram-copy-approval-response", {
    status: approvalResponse.status(),
    body: approvalBody,
  });
  expect(approvalResponse.status()).toBe(201);
  const approval = approvalBody.data;
  assert(approval.approvalId);
  await expect(
    modal.getByRole("combobox", { name: "Ready video", exact: true }),
  ).toHaveValue(prepared.media.id);
  await saveRead("instagram-copy-approved", approval);
  await modal
    .getByRole("checkbox", {
      name: "I understand this post will be public.",
      exact: true,
    })
    .check();
  await modal
    .getByRole("checkbox", { name: "AI-generated media", exact: true })
    .check();
  const local = new Date(Date.now() + 60 * 60 * 1000)
    .toISOString()
    .slice(0, 16);
  await modal.getByLabel("Local date and time", { exact: true }).fill(local);
  await modal
    .getByRole("textbox", { name: "IANA time zone", exact: true })
    .fill("UTC");
  await capture("instagram-compatible-copy-selected");
  const reviewReply = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname ===
        `/api/publishing/workspaces/${workspaceId}/placements/review`,
    { timeout: 90_000 },
  );
  await action(
    "Review the exact Instagram copy, caption, hashtag and campaign",
    () =>
      modal
        .getByRole("button", { name: "Review schedule", exact: true })
        .click(),
  );
  const reviewResponse = await reviewReply;
  const reviewBody = await reviewResponse.json();
  await saveRead("instagram-placement-review-response", {
    status: reviewResponse.status(),
    body: reviewBody,
  });
  expect(reviewResponse.status()).toBe(200);
  const review = reviewBody.data;
  expect(review.snapshot.campaignId).toBe(campaignId);
  expect(review.snapshot.caption).toBe(approvedCaption);
  await saveRead("instagram-placement-reviewed", review);
  await expect(
    modal.getByRole("button", { name: "Approve and schedule", exact: true }),
  ).toBeVisible();
  const confirmReply = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname ===
        `/api/publishing/workspaces/${workspaceId}/placements/confirm`,
    { timeout: 90_000 },
  );
  await action("Approve and schedule the frozen Instagram placement", () =>
    modal
      .getByRole("button", { name: "Approve and schedule", exact: true })
      .click(),
  );
  const confirmedResponse = await confirmReply;
  const confirmationBody = await confirmedResponse.json();
  await saveRead("instagram-placement-confirm-response", {
    status: confirmedResponse.status(),
    body: confirmationBody,
  });
  expect(confirmedResponse.status()).toBe(200);
  const placement = confirmationBody.data;
  await saveRead("instagram-placement-confirmed", placement);
  await expect(modal.getByText(/Scheduled for /)).toBeVisible();
  await modal.getByRole("link", { name: "Open Calendar", exact: true }).click();
  await page.waitForURL("**/strategy/calendar");
  await page
    .getByRole("combobox", { name: "Display timezone" })
    .selectOption("UTC");
  await page.reload();
  await page
    .getByRole("combobox", { name: "Display timezone" })
    .selectOption("UTC");
  const date = placement.scheduledAt.slice(0, 10);
  const day = page.getByRole("button", {
    name: new RegExp(`^${date}(, Today)?$`),
  });
  await expect(day).toContainText(/placement/);
  await day.click();
  await expect(page.getByText(/· scheduled/)).toBeVisible();
  await capture("instagram-scheduled-calendar-reloaded");
  const postgres = createRequire(path.join(root, "apps/web/package.json"))(
    "postgres",
  );
  const db = postgres(state.database, {
    max: 1,
    prepare: false,
    connection: { default_transaction_read_only: true },
  });
  try {
    const [identity] =
      await db`SELECT current_setting('data_directory') AS directory,current_setting('server_version_num') AS version,current_database() AS name,current_user AS role,host(inet_server_addr()) AS address,inet_server_port() AS port,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`;
    assert.deepEqual(
      identity,
      state.controlled_meta_transport.postgres_identity,
    );
    const rows = await db.unsafe(
      `SELECT p.state,j.id AS job_id,j.status AS job_status,(j.not_before>clock_timestamp()) AS future,j.required_role,s.mode,s.caption,s.campaign_id,s.media_id,s.execution_approval_id,s.snapshot_digest,p.approved_digest,j.snapshot_digest AS job_digest,o.protocol,o.state AS operation_state,r.state AS reservation_state,l.requested::text,l.committed::text,l.held::text,l.released::text,u.meter_limit::text,u.used::text,u.held::text AS total_held,m.source_job_id,m.quota_state,(SELECT count(*)::int FROM publishing_jobs k WHERE k.workspace_id=p.workspace_id AND k.placement_id=p.id) AS job_count,(SELECT count(*)::int FROM publishing_reviews k WHERE k.workspace_id=p.workspace_id AND k.placement_id=p.id) AS approval_count,(SELECT count(*)::int FROM creative_instagram_copy_retentions k WHERE k.workspace_id=p.workspace_id AND k.placement_id=p.id AND k.released_at IS NULL) AS retention_count,(SELECT count(*)::int FROM publishing_pilot_post_phases k WHERE k.workspace_id=p.workspace_id AND k.operation_id=o.id) AS phase_count,(SELECT count(*)::int FROM publishing_pilot_post_outcomes k WHERE k.workspace_id=p.workspace_id AND k.operation_id=o.id) AS outcome_count FROM publishing_placements p JOIN publishing_placement_snapshots s ON s.workspace_id=p.workspace_id AND s.placement_id=p.id AND s.revision=p.current_revision JOIN publishing_jobs j ON j.workspace_id=p.workspace_id AND j.placement_id=p.id JOIN publishing_pilot_post_operations o ON o.workspace_id=p.workspace_id AND o.job_id=j.id JOIN billing_pilot_reservations r ON r.id=o.reservation_id AND r.workspace_id=o.workspace_id JOIN billing_pilot_reservation_lines l ON l.reservation_id=r.id AND l.meter='publishing.posts' JOIN billing_pilot_usage u ON u.grant_id=o.grant_id AND u.meter=l.meter JOIN creative_media m ON m.workspace_id=s.workspace_id AND m.id=s.media_id WHERE p.workspace_id=$1::uuid AND p.id=$2::uuid`,
      [workspaceId, placement.placementId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      state: "scheduled",
      job_status: "ready",
      future: true,
      required_role: "member",
      mode: "instagram_reels",
      caption: approvedCaption,
      campaign_id: campaignId,
      media_id: prepared.media.id,
      execution_approval_id: approval.approvalId,
      protocol: "pilot_publishing_post_v3",
      operation_state: "ready",
      reservation_state: "held",
      requested: "1",
      committed: "0",
      held: "1",
      released: "0",
      meter_limit: "50",
      used: "0",
      total_held: "1",
      source_job_id: null,
      quota_state: "committed",
      job_count: 1,
      approval_count: 1,
      retention_count: 1,
      phase_count: 0,
      outcome_count: 0,
    });
    expect(rows[0].approved_digest).toBe(rows[0].snapshot_digest);
    expect(rows[0].job_digest).toBe(rows[0].snapshot_digest);
    await saveRead("instagram-scheduled-database-proof", rows);
    const [counts] = await db.unsafe(
      `SELECT (SELECT count(*)::int FROM creative_jobs WHERE workspace_id=$1::uuid) AS generation_jobs,(SELECT count(*)::int FROM creative_instagram_copy_preparations WHERE workspace_id=$1::uuid) AS new_copy_preparations,(SELECT count(*)::int FROM publishing_accounts WHERE workspace_id=$1::uuid AND provider='youtube') AS seeded_youtube_accounts,(SELECT count(*)::int FROM publishing_instagram_public_receipts WHERE workspace_id=$1::uuid) AS public_receipts`,
      [workspaceId],
    );
    expect(counts).toEqual({
      generation_jobs: 1,
      new_copy_preparations: 1,
      seeded_youtube_accounts: 0,
      public_receipts: 0,
    });
    await saveRead("instagram-producer-and-no-dispatch-proof", counts);
  } finally {
    await db.end();
  }
  return placement;
}
