import type { UIMessage } from "ai";
import { and, desc, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { ChatError, type ChatScope, type SavedChat } from "./model";
import { conversations } from "./schema";

export type ChatDatabase = Pick<
  PostgresJsDatabase,
  "select" | "insert" | "update"
>;
type Row = typeof conversations.$inferSelect;
const scoped = (scope: ChatScope, id?: string) =>
  and(
    eq(conversations.ownerId, scope.userId),
    eq(conversations.workspace, scope.workspace),
    id ? eq(conversations.id, id) : undefined,
  );
const serialize = (row: Row): SavedChat => ({
  id: row.id,
  title: row.title,
  messages: row.messages,
  pending: row.pending ?? undefined,
  version: row.version,
  updatedAt: row.updatedAt.getTime(),
  busy: !!row.activeUntil && row.activeUntil.getTime() > Date.now(),
});
export function createChatRepository(db: ChatDatabase) {
  return {
    async status(scope: ChatScope, id: string) {
      const [row] = await db
        .select({
          version: conversations.version,
          activeUntil: conversations.activeUntil,
          hasLibrary: sql<boolean>`jsonb_path_exists(${conversations.messages}, '$[*].parts[*] ? (@.type == "data-library")')`,
        })
        .from(conversations)
        .where(scoped(scope, id))
        .limit(1);
      return row
        ? {
            version: row.version,
            hasLibrary: row.hasLibrary,
            busy: !!row.activeUntil && row.activeUntil.getTime() > Date.now(),
          }
        : undefined;
    },
    async list(scope: ChatScope) {
      const rows = await db
        .select({
          id: conversations.id,
          title: conversations.title,
          updatedAt: conversations.updatedAt,
          version: conversations.version,
          activeUntil: conversations.activeUntil,
          preview: sql<string>`left(coalesce(${conversations.messages}->-1->'parts'->0->>'text', 'New conversation'), 120)`,
        })
        .from(conversations)
        .where(scoped(scope))
        .orderBy(desc(conversations.updatedAt), desc(conversations.id))
        .limit(30);
      return rows.map(({ activeUntil, updatedAt, ...row }) => ({
        ...row,
        updatedAt: updatedAt.getTime(),
        busy: !!activeUntil && activeUntil.getTime() > Date.now(),
      }));
    },
    async get(scope: ChatScope, id: string) {
      const [row] = await db
        .select()
        .from(conversations)
        .where(scoped(scope, id))
        .limit(1);
      return row ? serialize(row) : undefined;
    },
    async create(
      scope: ChatScope,
      input: {
        id: string;
        title: string;
        messages: UIMessage[];
        pending?: string;
      },
    ) {
      await db
        .insert(conversations)
        .values({ ...input, ownerId: scope.userId, workspace: scope.workspace })
        .onConflictDoNothing({ target: conversations.id });
      const chat = await this.get(scope, input.id);
      if (!chat) throw new ChatError(404, "Chat unavailable.");
      return chat;
    },
    async begin(
      scope: ChatScope,
      id: string,
      version: number,
      messages: UIMessage[],
      token: string,
    ) {
      const [row] = await db
        .update(conversations)
        .set({
          messages,
          pending: null,
          version: sql`${conversations.version} + 1`,
          activeToken: token,
          activeUntil: new Date(Date.now() + 120000),
          updatedAt: new Date(),
        })
        .where(
          and(
            scoped(scope, id),
            eq(conversations.version, version),
            or(
              isNull(conversations.activeUntil),
              lt(conversations.activeUntil, new Date()),
            ),
          ),
        )
        .returning();
      if (!row)
        throw new ChatError(
          409,
          "This chat changed on another device or a reply is still running. Refresh and try again.",
        );
      return serialize(row);
    },
    async finish(
      scope: ChatScope,
      id: string,
      token: string,
      messages: UIMessage[],
    ) {
      const [row] = await db
        .update(conversations)
        .set({
          messages,
          version: sql`${conversations.version} + 1`,
          activeToken: null,
          activeUntil: null,
          updatedAt: new Date(),
        })
        .where(and(scoped(scope, id), eq(conversations.activeToken, token)))
        .returning();
      if (!row)
        throw new ChatError(409, "A newer reply has already been saved.");
      return serialize(row);
    },
  };
}
export type ChatRepository = ReturnType<typeof createChatRepository>;
