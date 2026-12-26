import { getDocument, GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

// Only `syllabus-file.ts` loads this module, once a student chooses a PDF. It
// brings Mozilla's PDF reader with it, more code than the rest of the page.
// The legacy build also runs in browsers that are a few years old.

GlobalWorkerOptions.workerSrc = workerUrl;

/** The text of a PDF, line by line. It stops after `enough` characters. */
export async function textOfPdf(file: File, enough: number) {
  const reading = getDocument({ data: await file.arrayBuffer() });
  try {
    const pdf = await reading.promise;
    let text = "";
    for (let number = 1; number <= pdf.numPages && text.length <= enough; number += 1) {
      const page = await pdf.getPage(number);
      const { items } = await page.getTextContent();
      for (const item of items) {
        if ("str" in item) text += `${item.str}${item.hasEOL ? "\n" : ""}`;
      }
      text += "\n";
    }
    return text;
  } finally {
    await reading.destroy();
  }
}
