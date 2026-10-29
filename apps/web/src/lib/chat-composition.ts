import { createChatRepository } from "@/modules/chat/repository";
import { database } from "@/modules/users/infrastructure/database";

export const chatRepository = createChatRepository(database);
