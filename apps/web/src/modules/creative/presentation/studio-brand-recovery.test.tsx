// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { type ComponentProps, StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import { studioGenerationCapabilities } from "../domain/generation-catalog";
import { brandImageInputRequirement } from "../domain/generation-input-requirements";
import {
  OPENAI_BRAND_IMAGE_MODEL_KEY as model,
  OPENAI_BRAND_IMAGE_MODEL_VERSION as version,
} from "../infrastructure/providers/openai-brand-image-reference";
import { StudioBuilder } from "./studio-builder";

const auth = vi.hoisted(() => ({
  isSignedIn: true,
  isLoaded: true,
  sessionId: "session-a",
  userId: "clerk-a",
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => auth,
  useClerk: () => ({ signOut: vi.fn() }),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("tab=images"),
}));
vi.mock("next/image", () => ({
  default: ({
    unoptimized: _unoptimized,
    ...props
  }: ComponentProps<"img"> & { unoptimized?: boolean }) => (
    // biome-ignore lint/performance/noImgElement: controlled Next Image mock exercises native preview events.
    <img {...props} alt={props.alt ?? ""} />
  ),
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));
vi.mock("@/components/fastlane/app", () => ({
  UploadArea: () => <span>Controlled media upload</span>,
}));
const wid = "20000000-0000-4000-8000-000000000011",
  actorId = "20000000-0000-4000-8000-000000000012";
const id = (n: number) =>
  `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [creativeId, variantId, quoteId, jobId, imageId, otherId] = [
  1, 2, 3, 4, 5, 6,
].map(id);
const ok = (data: unknown, status = 200) =>
  Response.json({ data, meta: { requestId: "abc" } }, { status });
const err = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message, requestId: "abc" } }, { status });
function deferred<T = Response>() {
  let resolve!: (r: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((r, j) => {
    resolve = r;
    reject = j;
  });
  return { resolve, reject, promise };
}
const original = () => ({
  actor: {
    id: actorId,
    displayName: "Member",
    imageUrl: null,
    email: null,
    timezone: "UTC",
    region: null,
  },
  workspaces: [
    {
      id: wid,
      name: "Scope",
      role: "member",
      joinedAt: "2025-01-01T00:00:00.000Z",
    },
  ],
  selectedWorkspaceId: wid,
  preferenceVersion: 1,
  nextWorkspaceCursor: null,
});
let bootstrap = original();
let calls: { path: string; init: RequestInit }[] = [];
const notify = vi.fn(),
  saved = vi.fn();
const steps = (s: string) =>
  calls.filter(({ path }) => path.split("/creative/")[1]?.startsWith(s));
const writes = (s: string) =>
  steps(s).filter(({ init }) => init.method === "POST");
const btn = (name: string | RegExp) =>
  screen.getByRole("button", { name }) as HTMLButtonElement;
const maybe = (name: string | RegExp) =>
  screen.queryByRole("button", { name }) as HTMLButtonElement | null;
const click = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(btn(name));
  });
};
const prompt = "Use an exact reviewed image",
  approval = "Approve and generate · Included · 1 static output";
const exact = (version = "2") => ({
  id: wid,
  version,
  contentHash: "a".repeat(64),
});
const review = () => ({
  formatKey: "ai",
  modeKey: "ai:image",
  model,
  capabilityVersion: version,
  requirement: brandImageInputRequirement,
  eligible: true,
  reason: null,
  brandRef: exact(),
  context: {
    facts: [{ key: "name", value: "Reviewed Company", source: "user" }],
    sellingMode: "products",
    products: [{ name: "Tea", priceDisplay: "3.00" }],
    rules: { do: ["Be concrete"], dont: ["Make promises"] },
    promotion: { text: "10% off", lastDay: null },
    pronunciation: { text: "tay", confirmed: true },
  },
  image: {
    assetId: imageId,
    version: "2",
    mimeType: "image/webp",
    measuredBytes: 768000,
    usage: "general_photo",
    productId: null,
  },
});
const quote = () => ({
  quoteId,
  inputHash: "c".repeat(64),
  price: { kind: "included", action: "creative.static", units: "1" },
  expiresAt: new Date(Date.now() + 60000).toISOString(),
});
const accepted = () => ok({ jobId, state: "queued" }, 202);
const progress = (executionState = "running", job = jobId) =>
  ok({
    job: {
      id: job,
      operation: "image",
      executionState,
      settlementState:
        executionState === "output_verified" ? "captured" : "reserved",
      outputs:
        executionState === "output_verified"
          ? [
              {
                url: "/controlled/result",
                mime: "image/webp",
                expiresInSeconds: 300,
              },
            ]
          : [],
    },
  });
const response = (path: string, _init: RequestInit) => {
  if (path === "/api/identity/bootstrap") return ok(bootstrap);
  if (path.endsWith("/capabilities"))
    return ok({
      capabilities: studioGenerationCapabilities(
        [
          {
            id: model,
            label: "Brand reference image",
            operation: "image",
            inputRequirement: brandImageInputRequirement,
          },
        ],
        true,
      ),
    });
  if (path.includes("/media?")) return ok({ media: [] });
  if (path.includes("/sets?")) return ok({ sets: [] });
  if (path.includes("/brand-reference?")) return ok(review());
  if (path.endsWith("/creatives"))
    return ok(
      { creative: { id: creativeId, title: "Images draft", version: 1 } },
      201,
    );
  if (path.endsWith("/variants"))
    return ok({ variant: { id: variantId, inputHash: "f".repeat(64) } }, 201);
  if (path.endsWith("/quotes")) return ok(quote(), 201);
  if (path.endsWith("/jobs")) return accepted();
  if (path.endsWith(`/jobs/${jobId}`)) return progress();
  throw Error(`Unexpected local request ${path}`);
};
function Gate() {
  const ws = useWorkspace();
  return ws.status === "ready" && ws.actor && ws.selectedWorkspace ? (
    <>
      <button
        type="button"
        onClick={() => ws.updatePreferenceVersion(ws.preferenceVersion + 1)}
      >
        Touch preference
      </button>
      <StudioBuilder
        key={`${ws.actor.id}:${ws.selectedWorkspace.id}:${ws.generation}`}
        slug="ai"
        notify={notify}
        onSaved={saved}
      />
    </>
  ) : null;
}
const scope = (strict = false) => {
  const elem = (
    <WorkspaceProvider>
      <Gate />
    </WorkspaceProvider>
  );
  return strict ? <StrictMode>{elem}</StrictMode> : elem;
};
async function mount(
  handle?: (
    path: string,
    init: RequestInit,
  ) => Response | Promise<Response> | undefined,
  strict = false,
) {
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    calls.push({ path, init });
    if (calls.length > 80) throw Error("loop");
    return handle?.(path, init) ?? response(path, init);
  });
  const view = render(scope(strict));
  await act(async () => {});
  expect(btn("Save draft").disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("Prompt"), {
    target: { value: prompt },
  });
  await click("Save draft");
  expect(btn("Review Brand image input").disabled).toBe(false);
  return view;
}
async function inspect() {
  await click("Review Brand image input");
  await click("Inspect exact Brand image");
  const image = screen.getByAltText("Exact Brand reference image");
  expect(image.getAttribute("src")).toBe(
    "/api/workspaces/" +
      wid +
      "/creative/media/" +
      imageId +
      "/preview?version=2",
  );
  fireEvent.load(image);
  fireEvent.click(
    screen.getByRole("checkbox", { name: /I reviewed this exact/ }),
  );
  await click("Use reviewed Brand input");
  expect(btn("Get current quote").disabled).toBe(false);
}
const exactRetry = (path: string) => {
  const c = writes(path);
  expect(c).toHaveLength(2);
  expect(c[0].init.body).toEqual(c[1].init.body);
  expect(new Headers(c[0].init.headers).get("Idempotency-Key")).toEqual(
    new Headers(c[1].init.headers).get("Idempotency-Key"),
  );
  expect(new Headers(c[0].init.headers).get("Idempotency-Key")).toMatch(
    /^[a-f0-9-]{36}$/,
  );
};
const events = (s: string) =>
  act(async () => {
    window.dispatchEvent(new Event(s));
  });
const advance = (n = 3000) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(n);
  });
const freeze = () =>
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
beforeEach(() => {
  auth.isSignedIn = true;
  auth.isLoaded = true;
  auth.sessionId = "session-a";
  auth.userId = "clerk-a";
  calls = [];
  bootstrap = original();
  notify.mockClear();
  saved.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it.each([true, false])(
  "full hosted member and exact body %s",
  async (strict) => {
    await mount(undefined, strict);
    await inspect();
    await click("Get current quote");
    const body = JSON.parse(writes("quotes")[0].init.body as string);
    expect(body).toEqual({
      operation: "image",
      formatKey: "ai",
      modeKey: "ai:image",
      creativeId,
      variantId,
      prompt,
      model,
      options: {},
      media: [],
      sets: [],
      inspiration: [],
      brandRef: exact(),
    });
    expect(JSON.parse(writes("creatives")[1].init.body as string)).toEqual({
      input: {
        formatKey: "ai",
        modeKey: "ai:image",
        prompt,
        options: {},
        media: [],
        sets: [],
      },
    });
    expect(writes("jobs")).toHaveLength(0);
    expect(steps("brand-reference")[0].path.endsWith(`?model=${model}`)).toBe(
      true,
    );
    await click(approval);
    expect(JSON.parse(writes("jobs")[0].init.body as string)).toEqual({
      quoteId,
      approved: true,
    });
    expect(document.body.textContent).toContain(`Job ${jobId}`);
  },
);
it.each(["quotes", "jobs"])(
  "lost reply survives unrelated rerender, expiry and retry %s",
  async (stage) => {
    freeze();
    await mount((path) => {
      if (path.endsWith(`/${stage}`) && writes(stage).length === 1)
        throw Error("lost");
      return undefined;
    });
    await inspect();
    await click("Get current quote");
    if (stage === "jobs") await click(approval);
    await click("Touch preference");
    await advance(62000);
    expect(btn("Save a new draft revision").disabled).toBe(true);
    await click(
      stage === "quotes"
        ? "Retry exact quote request"
        : "Retry exact generation request",
    );
    exactRetry(stage);
    if (stage === "jobs")
      expect(document.body.textContent).toContain(`Job ${jobId}`);
    else expect(btn(approval).disabled).toBe(false);
  },
);
it.each(["quotes", "jobs"])(
  "409 current refusal withdraws prior review and requires deliberate re-review %s",
  async (stage) => {
    await mount((path) =>
      path.endsWith(`/${stage}`) && writes(stage).length === 1
        ? err(409, "CONFLICT", "Current reference changed")
        : undefined,
    );
    await inspect();
    await click("Get current quote");
    if (stage === "jobs") await click(approval);
    expect(btn("Get current quote").disabled).toBe(true);
    expect(maybe(/Retry exact/)).toBeNull();
    await inspect();
    await click("Get current quote");
    if (stage === "jobs") await click(approval);
    const c = writes(stage);
    expect(c).toHaveLength(2);
    expect(new Headers(c[0].init.headers).get("Idempotency-Key")).not.toEqual(
      new Headers(c[1].init.headers).get("Idempotency-Key"),
    );
    expect(writes("creatives")).toHaveLength(2);
  },
);
it.each(["quotes", "jobs", "brand-reference"])(
  "held response after real session recross %s",
  async (stage) => {
    const held = deferred();
    const view = await mount((path) =>
      path.includes(`/${stage}`) ? held.promise : undefined,
    );
    if (stage === "brand-reference") await click("Review Brand image input");
    else {
      await inspect();
      await click("Get current quote");
      if (stage === "jobs") await click(approval);
    }
    for (const sessionId of ["b", "session-a"]) {
      auth.sessionId = sessionId;
      view.rerender(scope());
      await act(async () => {});
    }
    await act(async () => {
      held.resolve(
        stage === "quotes"
          ? ok(quote(), 201)
          : stage === "jobs"
            ? accepted()
            : ok(review()),
      );
    });
    expect(maybe(/Approve and generate/)).toBeNull();
    expect(document.body.textContent).not.toContain(`Job ${jobId}`);
    expect(document.body.textContent).not.toContain("Reviewed Company");
    expect(btn("Review Brand image input").disabled).toBe(true);
  },
);
it.each(["quotes", "jobs"])(
  "held response after real workspace change %s",
  async (stage) => {
    const held = deferred();
    await mount((path) =>
      path.includes(`/${stage}`) ? held.promise : undefined,
    );
    await inspect();
    await click("Get current quote");
    if (stage === "jobs") await click(approval);
    bootstrap.workspaces[0].id = otherId;
    bootstrap.selectedWorkspaceId = otherId;
    await events("focus");
    await act(async () => {
      held.resolve(stage === "quotes" ? ok(quote(), 201) : accepted());
    });
    expect(maybe(/Approve and generate/)).toBeNull();
    expect(document.body.textContent).not.toContain(`Job ${jobId}`);
    expect(document.body.textContent).not.toContain("Reviewed Company");
    expect(btn("Review Brand image input").disabled).toBe(true);
  },
);
it("real WorkspaceProvider signout drops held approval", async () => {
  const held = deferred();
  const view = await mount((path) =>
    path.endsWith("/jobs") ? held.promise : undefined,
  );
  await inspect();
  await click("Get current quote");
  await click(approval);
  auth.isSignedIn = false;
  view.rerender(scope());
  await act(async () => {
    held.resolve(accepted());
  });
  expect(document.body.textContent).not.toContain(`Job ${jobId}`);
  expect(maybe("Save draft")).toBeNull();
});
it("verified job output remains visible when earlier read resolves after latest successful read", async () => {
  freeze();
  const stale = deferred();
  await mount((path) =>
    path.endsWith(`/jobs/${jobId}`)
      ? [progress("queued"), stale.promise, progress("output_verified")][
          steps("jobs/").length - 1
        ]
      : undefined,
  );
  await inspect();
  await click("Get current quote");
  await click(approval);
  await advance();
  await advance();
  await advance();
  expect(screen.getByText("Open verified result")).toBeTruthy();
  await act(async () => {
    stale.resolve(progress("running"));
  });
  expect(screen.queryByText("Open verified result")).toBeTruthy();
});
it("a quote expiring between timer ticks cannot be approved", async () => {
  freeze();
  await mount((path) =>
    path.endsWith("/quotes")
      ? ok(
          { ...quote(), expiresAt: new Date(Date.now() + 400).toISOString() },
          201,
        )
      : undefined,
  );
  await inspect();
  await click("Get current quote");
  await advance(500);
  await click(approval);
  expect(writes("jobs")).toHaveLength(0);
});
it.each(["focus", "online"])(
  "automatic %s with unchanged actor and workspace retains unconfirmed approved job recovery",
  async (event) => {
    await mount((path) => {
      if (path.endsWith("/jobs")) throw Error("response lost");
      return undefined;
    });
    await inspect();
    await click("Get current quote");
    await click(approval);
    expect(btn("Retry exact generation request")).toBeTruthy();
    await events(event);
    expect(maybe("Retry exact generation request")).toBeTruthy();
  },
);

it.each(["focus", "online"])(
  "retains a held approval across %s before its lost response, then explicitly replays it",
  async (event) => {
    const held = deferred();
    await mount((path) =>
      path.endsWith("/jobs") && writes("jobs").length === 1
        ? held.promise
        : undefined,
    );
    await inspect();
    await click("Get current quote");
    await click(approval);
    await events(event);
    expect(writes("jobs")).toHaveLength(1);
    expect(btn("Submitting…").disabled).toBe(true);
    expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe(
      prompt,
    );
    await act(async () => held.reject(Error("Committed response lost")));
    await click("Retry exact generation request");
    exactRetry("jobs");
    expect(document.body.textContent).toContain(`Job ${jobId}`);
    expect(btn("Get current quote").disabled).toBe(true);
    expect(btn("Save a new draft revision").disabled).toBe(false);
    expect(writes("quotes")).toHaveLength(1);
  },
);
it.each(["actor", "workspace", "session", "role"])(
  "does not recover an unresolved command after %s departure and return",
  async (change) => {
    const held = deferred();
    const view = await mount((path) =>
      path.endsWith("/jobs") ? held.promise : undefined,
    );
    await inspect();
    await click("Get current quote");
    await click(approval);
    const originalBootstrap = original();
    if (change === "actor") bootstrap.actor.id = otherId;
    if (change === "workspace") {
      bootstrap.workspaces[0].id = otherId;
      bootstrap.selectedWorkspaceId = otherId;
    }
    if (change === "session") auth.sessionId = "session-b";
    if (change === "role") bootstrap.workspaces[0].role = "owner";
    if (change === "session") {
      view.rerender(scope());
      await act(async () => {});
    } else await events("focus");
    expect(maybe("Retry exact generation request")).toBeNull();
    expect(maybe("Submitting…")).toBeNull();
    bootstrap = originalBootstrap;
    auth.sessionId = "session-a";
    if (change === "session") {
      view.rerender(scope());
      await act(async () => {});
    } else await events("focus");
    await act(async () => held.reject(Error("Late lost response")));
    expect(maybe("Retry exact generation request")).toBeNull();
    expect(maybe("Submitting…")).toBeNull();
    expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe(
      "",
    );
    expect(btn("Get current quote").disabled).toBe(true);
    expect(writes("jobs")).toHaveLength(1);
  },
);
it("reconciles only the original quote after refresh and requires a fresh review before new approval", async () => {
  await mount((path) => {
    if (path.endsWith("/quotes") && writes("quotes").length === 1)
      throw Error("Lost quote reply");
    return undefined;
  });
  await inspect();
  await click("Get current quote");
  await events("online");
  expect(writes("quotes")).toHaveLength(1);
  await click("Retry exact quote request");
  exactRetry("quotes");
  expect(btn(approval).disabled).toBe(true);
  expect(writes("jobs")).toHaveLength(0);
  expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe(
    prompt,
  );
});
it("retires the acknowledged variant while preserving its prompt and job, including after status readback", async () => {
  freeze();
  await mount();
  await inspect();
  await click("Get current quote");
  await click(approval);
  await advance();
  expect(btn("Get current quote").disabled).toBe(true);
  expect(btn("Review Brand image input").disabled).toBe(true);
  expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe(
    prompt,
  );
  expect(document.body.textContent).toContain(`Job ${jobId}`);
  expect(btn("Save a new draft revision").disabled).toBe(false);
  expect(writes("quotes")).toHaveLength(1);
});
it("never lets Job A reads overwrite a newer acknowledged Job B after POST-to-GET key changes", async () => {
  freeze();
  const stale = deferred();
  const second = id(88);
  await mount((path) => {
    if (path.endsWith("/variants") && writes("creatives").length > 2)
      return ok({ variant: { id: id(77), inputHash: "new" } }, 201);
    if (path.endsWith("/quotes") && writes("quotes").length === 2)
      return ok({ ...quote(), quoteId: id(66) }, 201);
    if (path.endsWith("/jobs") && writes("jobs").length === 2)
      return ok({ jobId: second, state: "queued" }, 202);
    if (path.endsWith(`/jobs/${jobId}`))
      return steps("jobs/").length === 1 ? progress("running") : stale.promise;
    if (path.endsWith(`/jobs/${second}`))
      return progress("output_verified", second);
  });
  await inspect();
  await click("Get current quote");
  await click(approval);
  await advance();
  await advance();
  fireEvent.change(screen.getByLabelText("Prompt"), {
    target: { value: "Deliberate second draft" },
  });
  await click("Save draft");
  await inspect();
  await click("Get current quote");
  await click(approval);
  await advance();
  expect(document.body.textContent).toContain(`Job ${second}`);
  await act(async () => stale.resolve(progress("running")));
  expect(document.body.textContent).toContain(`Job ${second}`);
  expect(document.body.textContent).not.toContain(`Job ${jobId}`);
  expect(screen.getByText("Open verified result")).toBeTruthy();
});

it("retains the exact approved retry if fresh capabilities disappear during rebootstrap", async () => {
  let available = true;
  await mount((path) => {
    if (path.endsWith("/jobs") && writes("jobs").length === 1)
      throw Error("Lost approved reply");
    if (path.endsWith("/capabilities") && !available)
      return ok({
        capabilities: [
          {
            formatKey: "ai",
            modeKey: "ai:image",
            available: false,
            models: [],
            options: [],
            reason: "Fresh producer unavailable",
          },
        ],
      });
  });
  await inspect();
  await click("Get current quote");
  await click(approval);
  available = false;
  await events("focus");
  expect(writes("jobs")).toHaveLength(1);
  expect(maybe(approval)).toBeNull();
  await click("Retry exact generation request");
  exactRetry("jobs");
  expect(document.body.textContent).toContain(`Job ${jobId}`);
  expect(btn("Get current quote").disabled).toBe(true);
  expect(writes("quotes")).toHaveLength(1);
});
it("keeps verified output and captured settlement when a later current poll lags", async () => {
  freeze();
  await mount((path) =>
    path.endsWith(`/jobs/${jobId}`)
      ? progress(steps("jobs/").length === 1 ? "output_verified" : "running")
      : undefined,
  );
  await inspect();
  await click("Get current quote");
  await click(approval);
  await advance();
  await advance();
  expect(screen.getByText("Open verified result")).toBeTruthy();
  expect(document.body.textContent).toContain("captured");
  expect(document.body.textContent).not.toContain("reserved");
});
it("expires the page-memory recovery bridge without issuing a replacement command", async () => {
  freeze();
  await mount((path) => {
    if (path.endsWith("/jobs")) throw Error("Lost approved reply");
    return undefined;
  });
  await inspect();
  await click("Get current quote");
  await click(approval);
  vi.setSystemTime(Date.now() + 15 * 60 * 1000 + 1);
  await events("focus");
  expect(maybe("Retry exact generation request")).toBeNull();
  expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe(
    "",
  );
  expect(writes("jobs")).toHaveLength(1);
  expect(writes("quotes")).toHaveLength(1);
});

it.each(["continuous", "held"])(
  "shows the completed result despite a newer %s read in flight",
  async (mode) => {
    freeze();
    const reads: ReturnType<typeof deferred<Response>>[] = [];
    await mount((path) => {
      if (!path.endsWith(`/jobs/${jobId}`)) return undefined;
      const pending = deferred();
      reads.push(pending);
      return pending.promise;
    });
    await inspect();
    await click("Get current quote");
    await click(approval);
    await advance();
    await advance();
    expect(reads).toHaveLength(2);
    if (mode === "continuous") {
      for (let index = 0; index < 3; index++) {
        await advance(1000);
        await act(async () =>
          reads[index].resolve(
            progress(index < 2 ? "running" : "output_verified"),
          ),
        );
        await advance(2000);
      }
    } else {
      await act(async () => reads[0].resolve(progress("output_verified")));
      await advance(6000);
    }
    expect(screen.getByText("Open verified result")).toBeTruthy();
    expect(document.body.textContent).toContain("captured");
  },
);
it("a stale status failure cannot override a completed result", async () => {
  freeze();
  const old = deferred();
  await mount((path) =>
    path.endsWith(`/jobs/${jobId}`)
      ? steps("jobs/").length === 1
        ? old.promise
        : progress("output_verified")
      : undefined,
  );
  await inspect();
  await click("Get current quote");
  await click(approval);
  await advance();
  await advance();
  await act(async () => old.reject(Error("Late unavailable")));
  expect(screen.getByText("Open verified result")).toBeTruthy();
  expect(document.body.textContent).not.toContain(
    "Job status refresh is unavailable",
  );
});
it("labels an unconfirmed approval as pending through same-account refresh", async () => {
  await mount((path) => {
    if (path.endsWith("/jobs")) throw Error("Reply lost");
    return undefined;
  });
  await inspect();
  await click("Get current quote");
  await click(approval);
  const pending = () => {
    expect(maybe("Retry exact generation request")).toBeTruthy();
    expect(screen.queryByText("No generation job")).toBeNull();
    expect(document.body.textContent).not.toContain(
      "approve its current price to create a job",
    );
    expect(screen.getByText("Generation request unconfirmed")).toBeTruthy();
  };
  pending();
  await events("online");
  pending();
});
