// Passages that a model quotes from a student's text. The code looks them up in
// the text, so that nothing rests on words that the student never wrote.

/**
 * The words of a text in lower case with one space around each, so that whole
 * words can be looked up in it. No text holds a passage without words, because
 * that gives two spaces in a row.
 */
export function wordsOf(text: string) {
  return ` ${text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
}

export function onOneLine(text: string, longest: number) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > longest ? `${line.slice(0, longest - 1).trimEnd()}…` : line;
}
