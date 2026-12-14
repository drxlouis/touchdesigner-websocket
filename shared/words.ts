export const MAX_WORD_LENGTH = 20;

/** Central normalization for words used by the editor, archive, and visual. */
export function normalizeShardWord(input: string): string {
  const collapsed = normalizeRawShardWord(input);
  const characters = Array.from(collapsed);
  if (characters.length <= MAX_WORD_LENGTH) return collapsed;

  const truncated = characters.slice(0, MAX_WORD_LENGTH + 1).join("");
  const lastSpace = truncated.lastIndexOf(" ");
  if (lastSpace > 0) return truncated.slice(0, lastSpace).trim();
  return characters.slice(0, MAX_WORD_LENGTH).join("");
}

export function normalizeInputShardWord(input: string): string {
  const normalized = normalizeRawShardWord(input);
  if (Array.from(normalized).length > MAX_WORD_LENGTH) {
    throw new RangeError(`Een woord mag maximaal ${MAX_WORD_LENGTH} tekens bevatten.`);
  }
  return normalized;
}

function normalizeRawShardWord(input: string) {
  return String(input)
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleUpperCase("nl-BE");
}

export function normalizeSingleWord(input: string): string {
  const word = input.normalize("NFC").trim();
  if (!word || /\s/u.test(word) || /[\u0000-\u001f\u007f]/u.test(word)) {
    throw new RangeError("AI-uitvoer moet uit precies één woord bestaan.");
  }
  if (Array.from(word).length > MAX_WORD_LENGTH) {
    throw new RangeError(`Een woord mag maximaal ${MAX_WORD_LENGTH} tekens bevatten.`);
  }
  return word.toLocaleUpperCase("nl-BE");
}
