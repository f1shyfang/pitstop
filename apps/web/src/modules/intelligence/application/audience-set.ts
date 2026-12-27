import { z } from "zod";
import { IntelligenceError } from "../domain/errors";

const audienceId = z.guid().toLowerCase();

export type AudienceRowInput = {
  id?: string;
  clientRowKey?: string;
  name: string;
  description?: string;
};

/** Use the same identities for the receipt digest and the ordered replacement. */
export function canonicalAudienceRows(rows: readonly AudienceRowInput[]) {
  const ids = new Set<string>();
  const draftKeys = new Set<string>();
  return rows.map((row) => {
    if (row.id !== undefined) {
      const id = audienceId.safeParse(row.id);
      if (!id.success || ids.has(id.data))
        throw new IntelligenceError("validation", "invalid_audience_id");
      ids.add(id.data);
      return { ...row, id: id.data };
    }
    if (row.clientRowKey !== undefined) {
      if (!row.clientRowKey || draftKeys.has(row.clientRowKey))
        throw new IntelligenceError(
          "validation",
          "invalid_audience_client_key",
        );
      draftKeys.add(row.clientRowKey);
    }
    return row;
  });
}
