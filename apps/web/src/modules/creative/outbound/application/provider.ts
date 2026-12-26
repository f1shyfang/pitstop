import type { Mode, Slot } from "../domain/model";
import type { providerContext, reviewContext } from "../domain/policies";

// The offline adapter runs reviews synchronously inside a workspace
// transaction. Never bind a network-based reviewer to this interface.
export interface OutboundFixture {
  readonly version: string;
  generate(input: {
    context: ReturnType<typeof providerContext>;
    mode: Mode;
    attemptKey: string;
  }): Promise<unknown>;
  review(input: {
    context: ReturnType<typeof reviewContext>;
    message?: { slot: Slot; text: string; preceding: string[] };
  }): unknown;
}
