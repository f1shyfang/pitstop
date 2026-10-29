import { DuplicateUserEmailError } from "../domain/errors";
import type { UserRepository } from "../domain/user-repository";
import { database } from "./database";
import { users } from "./schema";

export function createDrizzleUserRepository(): UserRepository {
  return {
    async create({ email }) {
      try {
        const [user] = await database
          .insert(users)
          .values({ email })
          .returning();
        return { ...user, email: user.email ?? email };
      } catch (error) {
        const databaseError =
          typeof error === "object" && error !== null && "cause" in error
            ? error.cause
            : error;
        if (
          typeof databaseError === "object" &&
          databaseError !== null &&
          "code" in databaseError &&
          databaseError.code === "23505"
        ) {
          throw new DuplicateUserEmailError(email);
        }
        throw error;
      }
    },
  };
}
