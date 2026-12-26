// Passages that a model quotes from a student's text. The code looks them up in
// the text, so that nothing rests on words that the student never wrote.

/** Scripts that put no spaces between words, and Korean, which joins small words to others. */
const UNSPACED = "\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Hangul}\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Khmer}\\p{sc=Myanmar}";
const WORD = new RegExp(`[${UNSPACED}]|(?:(?![${UNSPACED}])[\\p{L}\\p{N}])+`, "gu");

/** The words of a text as `wordsOf` gives them, in the case that they are written in. */
export function wordsAsWritten(text: string) {
  return ` ${(text.normalize("NFKC").match(WORD) ?? []).join(" ")} `;
}

/**
 * The words of a text in lower case with one space around each, so that whole
 * words can be looked up in it. Where a script puts no spaces between words, each
 * character is one. A text that has words holds no passage without any, because
 * that gives two spaces in a row.
 */
export function wordsOf(text: string) {
  return wordsAsWritten(text).toLowerCase();
}

export function onOneLine(text: string, longest: number) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > longest ? `${line.slice(0, longest - 1).trimEnd()}…` : line;
}
