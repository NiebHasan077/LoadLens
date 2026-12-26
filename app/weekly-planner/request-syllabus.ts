import type { SyllabusReading } from "@/lib/loadlens/syllabus";
import { askAi } from "../ask-ai";

const NO_ANSWER = "The AI did not answer. Check your connection and try again, or add the deadlines yourself.";

/** Asks an AI model for the deadlines in a syllabus. Returns them, or what to tell the student when there are none. */
export async function requestSyllabus(
  text: string,
  timezone: string,
  signal?: AbortSignal,
): Promise<SyllabusReading | { message: string }> {
  try {
    const { body, ok } = await askAi("syllabus", { text, timezone }, signal);
    const answer = body as SyllabusReading & { message?: string };
    return ok ? answer : { message: answer.message ?? NO_ANSWER };
  } catch {
    return { message: NO_ANSWER };
  }
}
