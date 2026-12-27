import { browserValue } from "./browser-value";

/** The AI Notice that the student of this browser agreed to, or null while AI is off. */
export const agreedNotice = browserValue("loadlens-ai-notice");

let isOfThisStudent = false;

/**
 * Says that the page has learned who uses this browser, and that the browser
 * remembers no agreement of somebody else (AccountProvider).
 */
export function trustAgreedNotice() {
  isOfThisStudent = true;
}

/** The notice that a request to an AI may name. None while it may be the agreement of the student before. */
export function noticeToName(): string | null {
  return isOfThisStudent ? agreedNotice.read() : null;
}
