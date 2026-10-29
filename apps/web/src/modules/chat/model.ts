import type { UIMessage } from "ai";
import { z } from "zod";

export const workspaceSchema = z.string().trim().min(1).max(128);
export const messageSchema = z.object({
  id: z.string().min(1).max(200),
  role: z.enum(["user", "assistant"]),
  parts: z
    .array(z.object({ type: z.literal("text"), text: z.string().max(12000) }))
    .min(1)
    .max(20),
});
export const historySchema = z
  .array(messageSchema)
  .max(100)
  .refine(
    (messages) =>
      messages.flatMap((m) => m.parts).reduce((n, p) => n + p.text.length, 0) <=
      60000,
    "This conversation is too long. Start a new chat.",
  );
export type ChatScope = { userId: string; workspace: string };
export type SavedChat = {
  id: string;
  title: string;
  messages: UIMessage[];
  updatedAt: number;
  version: number;
  pending?: string;
  busy: boolean;
};
export type ChatSummary = Pick<
  SavedChat,
  "id" | "title" | "updatedAt" | "version" | "busy"
> & { preview: string };
export function textMessages(messages: UIMessage[]): UIMessage[] {
  return messages
    .map((message) => ({
      id: message.id,
      role: message.role,
      parts: [
        {
          type: "text" as const,
          text: message.parts
            .filter((p) => p.type === "text")
            .map((p) => p.text)
            .join(""),
        },
      ],
    }))
    .filter((m) => m.parts[0].text.length > 0);
}
export class ChatError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
