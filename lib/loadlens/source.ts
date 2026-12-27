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

/** Who supplied an item, in the middle of a sentence. */
export function supplierOf({ kind }: Source) {
  return SUPPLIERS[kind];
}
