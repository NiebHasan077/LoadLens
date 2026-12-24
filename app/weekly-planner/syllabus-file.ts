/** The largest file that is read. A syllabus with pictures on each page is far smaller. */
const LARGEST_FILE = 25_000_000;
/** The most characters taken from a file, about a book, so that no file can stop the page. */
const MOST_TEXT = 500_000;

/** What the browser finds in a file, or what to tell the student when that is no text. */
export type SyllabusText = { text: string } | { problem: string };

async function textIn(file: File) {
  const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
  if (!isPdf) return file.text();
  // The server's part of the build leaves out what follows, so the Worker does
  // not carry a PDF reader that only the browser uses.
  if (import.meta.env.SSR) return "";
  const { textOfPdf } = await import("./pdf-text");
  return textOfPdf(file, MOST_TEXT);
}

/** Reads the text of a syllabus in the browser. A scanned PDF holds pictures of its pages and no text. */
export async function readSyllabusFile(file: File): Promise<SyllabusText> {
  if (file.size > LARGEST_FILE) return { problem: "This file is too large. Paste the text of the syllabus instead." };
  let text;
  try {
    text = (await textIn(file)).slice(0, MOST_TEXT).replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  } catch {
    return { problem: "LoadLens could not read this file. Paste the text of the syllabus instead." };
  }
  // A Word file or a picture is no text, although the browser reads it as some.
  if (text.includes("\0")) return { problem: "Choose a PDF or a text file, or paste the text of the syllabus." };
  return text ? { text } : { problem: "LoadLens found no text in this file, as in a scan. Paste the text of the syllabus instead." };
}
