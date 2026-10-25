export type QuoteInvalidationState = {
  inputRevision: number;
  hasQuote: boolean;
  isQuoting: boolean;
  hasSavedVariant: boolean;
};

export type QuoteInvalidationResult = {
  inputRevision: number;
  clearQuote: true;
  clearPrice: true;
  clearIdempotencyKey: true;
  clearSavedVariant: boolean;
  message?: string;
};

/** Invalidates both a displayed quote and any request currently being resolved. */
export function invalidateGenerationQuote(
  state: QuoteInvalidationState,
): QuoteInvalidationResult {
  return {
    inputRevision: state.inputRevision + 1,
    clearQuote: true,
    clearPrice: true,
    clearIdempotencyKey: true,
    clearSavedVariant: state.hasSavedVariant,
    message:
      state.hasQuote || state.isQuoting
        ? "Inputs changed. Request a new quote after saving the draft."
        : undefined,
  };
}

export function isQuoteResponseCurrent(
  requestedRevision: number,
  currentRevision: number,
) {
  return requestedRevision === currentRevision;
}
