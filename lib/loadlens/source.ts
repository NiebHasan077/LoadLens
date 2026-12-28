import type { SourceReference } from "./types.ts";

type Source = Pick<SourceReference, "kind">;

/** Whether an item is sample data. The student can change that, but not delete it. */
export function isSample({ kind }: Source) {
  return kind === "mock-university" || kind === "mock-canvas";
}

const SUPPLIERS: Record<SourceReference["kind"], string> = {
  "mock-university": "the university",
  "mock-canvas": "Canvas",
  calendar: "your calendar",
  syllabus: "your syllabus",
  manual: "you",
};

/** The source of a class or shift that takes place, without the mark of one that its calendar has called off. */
export function takingPlace(source: SourceReference): SourceReference {
  const again = { ...source };
  delete again.isCalledOff;
  return again;
}

/** Who supplied an item, in the middle of a sentence. */
export function supplierOf({ kind }: Source) {
  return SUPPLIERS[kind];
}
