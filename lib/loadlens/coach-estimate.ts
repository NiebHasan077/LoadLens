import type { CoachClarification, CoachLimitation, CoachMessage, CoachProposalIntent } from "./coach-contracts.ts";
import type { CoachRequest } from "./coach-request.ts";
import type { WaitingDeadline } from "./later-work.ts";
import { isSample, supplierOf } from "./source.ts";

// A deadline from a calendar or a syllabus waits until the student has said how
// long its work takes. Nobody else knows that, so the Coach asks for it, and a
// length that the model came up with never gets into a proposal.

const NUMBER = String.raw`(?:\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|ninety|half|couple)\b)`;
const NUMBER_PATTERN = new RegExp(NUMBER, "i");
/** A length of time, such as "3h", "90 minutes", "half an hour" or "a two-hour job". */
const LENGTH_PATTERN = new RegExp(
  String.raw`(?:${NUMBER}|\ban?\b)(?:[\s-]+(?:an?|of|more|full|good|whole))*[\s-]*(?:h|hrs?|hours?|m|mins?|minutes?)\b`,
  "i",
);
const ASKS_HOW_LONG_PATTERN = /\bhow (?:long|many (?:hours|minutes))\b/i;

/** What the student said, each time with what the Coach said after it. */
function turnsOf(messages: readonly CoachMessage[]) {
  const turns: Array<{ student: string; coach: string }> = [];
  for (const { role, text } of messages) {
    if (role === "student") turns.push({ student: text, coach: "" });
    else if (turns.length > 0) turns[turns.length - 1].coach += `\n${text}`;
  }
  return turns;
}

/**
 * Whether the student has said how long this work takes: in this message, in one that the Coach
 * has only asked back about since, or where the two spoke of the work by its name. A number alone
 * is a length when it answers the question how long.
 */
function hasSaidHowLong(title: string, { message, recentMessages }: CoachRequest) {
  const name = title.toLowerCase();
  const turns = turnsOf([...recentMessages, { role: "student", text: message }]);
  const lastSettled = turns.findLastIndex(({ coach }) => coach !== "" && !coach.includes("?"));
  return turns.some(({ coach, student }, index) => {
    const question = turns[index - 1]?.coach ?? "";
    // The number in a name such as "3-minute thesis" says nothing of its work.
    const said = student.toLowerCase().replaceAll(name, "");
    const namesLength = LENGTH_PATTERN.test(said)
      || ASKS_HOW_LONG_PATTERN.test(question) && NUMBER_PATTERN.test(said);
    return namesLength
      && (index > lastSettled || `${question}\n${student}\n${coach}`.toLowerCase().includes(name));
  });
}

/** What the student hears in place of a proposal for a deadline that waits, or null when it can go ahead. */
export function answerAboutWaiting(
  { deadlineAt, source, title }: WaitingDeadline,
  { changes, operation }: CoachProposalIntent,
  request: CoachRequest,
): CoachClarification | CoachLimitation | null {
  if (!source) {
    return {
      type: "limitation",
      message: `${title} waits for your estimate, which the Coach cannot give for you. Enter it in the planner, under Before planning.`,
    };
  }
  if (operation === "delete") {
    const instead = isSample(source) ? "" : " You can do that in the planner, under Before planning.";
    return {
      type: "limitation",
      message: `${title} comes from ${supplierOf(source)}, so the Coach cannot remove it.${instead}`,
    };
  }
  const isRenamed = changes.title !== null && changes.title.trim().toLowerCase() !== title.toLowerCase();
  const isMoved = changes.deadlineAt !== null && Date.parse(changes.deadlineAt) !== Date.parse(deadlineAt);
  if (isRenamed || isMoved) {
    return {
      type: "limitation",
      message: `${title} keeps the name and the deadline that it has in ${supplierOf(source)}. To plan it, I only need to know how long it takes.`,
    };
  }
  return changes.estimatedMinutes === null || !hasSaidHowLong(title, request)
    ? { type: "clarification", message: `How many hours do you expect to need for ${title}?` }
    : null;
}
