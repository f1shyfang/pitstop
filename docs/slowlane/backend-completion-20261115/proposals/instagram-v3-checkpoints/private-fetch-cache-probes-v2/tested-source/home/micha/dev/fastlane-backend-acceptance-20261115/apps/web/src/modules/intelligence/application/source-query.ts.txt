import { IntelligenceError } from "../domain/errors";

/** Shared admission/transport bound; preserve the existing raw input ceiling. */
export function validatedSourceQuery(query: string | undefined): string {
  if (!query || query.trim().length < 3 || query.length > 500)
    throw new IntelligenceError("validation", "invalid_search_query");
  return query.trim();
}
