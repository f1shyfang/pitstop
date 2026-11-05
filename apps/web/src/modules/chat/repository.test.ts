import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { UIMessage } from "ai";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type ChatDatabase,
  type ChatRepository,
  createChatRepository,
} from "./repository";

const owner = { userId: "owner", workspace: "harbourhack" };
const message: UIMessage = {
  id: "user-message",
  role: "user",
  parts: [{ type: "text", text: "Hello" }],
};
let pg: PGlite, repository: ChatRepository;
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(
    await readFile(
      new URL("../../../drizzle/0005_chat_history.sql", import.meta.url),
      "utf8",
    ),
  );
  repository = createChatRepository(drizzle(pg) as unknown as ChatDatabase);
});
afterAll(async () => {
  await pg.close();
});
const create = () =>
  repository.create(owner, {
    id: randomUUID(),
    title: "Campaign",
    messages: [],
    pending: "Hello",
  });

describe("Postgres chat persistence", () => {
  it("loads the same history from a separate repository instance (another device)", async () => {
    const chat = await create(),
      token = randomUUID();
    await repository.begin(owner, chat.id, 0, [message], token);
    const reply: UIMessage = {
      id: "reply",
      role: "assistant",
      parts: [{ type: "text", text: "Hi" }],
    };
    await repository.finish(owner, chat.id, token, [message, reply]);
    const secondDevice = createChatRepository(
      drizzle(pg) as unknown as ChatDatabase,
    );
    expect(await secondDevice.get(owner, chat.id)).toMatchObject({
      messages: [message, reply],
      version: 2,
      busy: false,
    });
    expect(
      (await secondDevice.list(owner)).find((c) => c.id === chat.id)?.preview,
    ).toBe("Hi");
  });
  it("checks versions and lease expiry without returning message content", async () => {
    const chat = await create();
    expect(await repository.status(owner, chat.id)).toEqual({
      version: 0,
      busy: false,
      hasLibrary: false,
    });
    await repository.begin(owner, chat.id, 0, [message], randomUUID());
    expect(await repository.status(owner, chat.id)).toEqual({
      version: 1,
      busy: true,
      hasLibrary: false,
    });
    await pg.query(
      "UPDATE chat_conversations SET active_until=now()-interval '1 second' WHERE id=$1",
      [chat.id],
    );
    expect(await repository.status(owner, chat.id)).toEqual({
      version: 1,
      busy: false,
      hasLibrary: false,
    });
    expect(
      await repository.status({ ...owner, userId: "other" }, chat.id),
    ).toBeUndefined();
    expect(
      await repository.status({ ...owner, workspace: "other" }, chat.id),
    ).toBeUndefined();
  });
  it("detects persisted library references even when hydrated content would be redacted", async () => {
    const saved = await repository.create(owner, {
      id: randomUUID(),
      title: "Library",
      messages: [
        {
          id: "library",
          role: "assistant",
          parts: [{ type: "data-library", data: {} }],
        },
      ],
    });
    expect(await repository.status(owner, saved.id)).toMatchObject({
      hasLibrary: true,
    });
  });
  it("isolates users and workspaces even when a chat ID is known", async () => {
    const chat = await create();
    for (const scope of [
      { ...owner, userId: "other" },
      { ...owner, workspace: "other" },
    ]) {
      expect(await repository.get(scope, chat.id)).toBeUndefined();
      expect(await repository.list(scope)).toEqual([]);
      await expect(
        repository.begin(scope, chat.id, 0, [message], randomUUID()),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        repository.create(scope, {
          id: chat.id,
          title: "Overwrite",
          messages: [],
        }),
      ).rejects.toMatchObject({ status: 404 });
    }
  });
  it("accepts only one simultaneous turn and rejects stale device versions", async () => {
    const chat = await create();
    const results = await Promise.allSettled([
      repository.begin(owner, chat.id, 0, [message], randomUUID()),
      repository.begin(owner, chat.id, 0, [message], randomUUID()),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    await expect(
      repository.begin(owner, chat.id, 0, [message], randomUUID()),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("imports browser history idempotently without replacing newer server messages", async () => {
    const id = randomUUID();
    await repository.create(owner, {
      id,
      title: "Imported",
      messages: [message],
    });
    const first = await repository.get(owner, id);
    await repository.create(owner, { id, title: "Old snapshot", messages: [] });
    expect(await repository.get(owner, id)).toEqual(first);
  });
  it("recovers an expired turn and prevents its late response from overwriting the replacement", async () => {
    const chat = await create(),
      old = randomUUID(),
      current = randomUUID();
    await repository.begin(owner, chat.id, 0, [message], old);
    await pg.query(
      "update chat_conversations set active_until = now() - interval '1 second' where id = $1",
      [chat.id],
    );
    await repository.begin(owner, chat.id, 1, [message], current);
    await expect(
      repository.finish(owner, chat.id, old, []),
    ).rejects.toMatchObject({ status: 409 });
    await repository.finish(owner, chat.id, current, [message]);
    expect((await repository.get(owner, chat.id))?.messages).toEqual([message]);
  });
});
