/** Keep author whitespace intact and reject non-text controls and unpaired surrogates. */
export function isPlainDraftText(text: string): boolean {
  for (const character of text) {
    const point = character.codePointAt(0) ?? 0;
    if (
      (point < 32 && point !== 9 && point !== 10 && point !== 13) ||
      (point >= 127 && point <= 159) ||
      (point >= 0xd800 && point <= 0xdfff)
    )
      return false;
  }
  return true;
}
