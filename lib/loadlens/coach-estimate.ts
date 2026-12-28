import { changesWhatIsImported } from "./coach-actions.ts";
import type { CoachClarification, CoachLimitation, CoachMessage, CoachProposalIntent } from "./coach-contracts.ts";
import type { CoachRequest } from "./coach-request.ts";
import { saysWeekChanged, withoutChatSentences } from "./coach-words.ts";
import type { WaitingDeadline } from "./later-work.ts";
import { isSaid, lengthsIn } from "./said-length.ts";
import { replaceName, withoutCourse } from "./same-work.ts";
import { isSample, supplierOf } from "./source.ts";
import type { FlexibleTask } from "./types.ts";

// How long work takes, only the student knows. A deadline from a calendar or a syllabus waits until they
// have said it, so the Coach asks, and a length that they have not named never gets into a proposal.

/** For a question such as "How many hours do you expect to need?", in whatever words the model asks it. */
const ASKS_HOW_LONG_PATTERN = /\b(?:how (?:long|much time)|hours?|minutes?|estimate)\b/i;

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
 * Whether the student has named this length for some work: in this message, in one that the Coach has
 * only asked back about since, or where the two spoke of the work by its name. A number alone is a length
 * when it answers the question how long, and "an hour more" is one beside the length so far.
 */
function hasNamed(
  minutes: number,
  { estimatedMinutes, title }: { estimatedMinutes?: number; title: string },
  { message, recentMessages }: CoachRequest,
) {
  const name = withoutCourse(title);
  const turns = turnsOf([...recentMessages, { role: "student", text: message }]);
  const lastSettled = turns.findLastIndex(({ coach }) => coach !== "" && !coach.includes("?"));
  const lastChange = turns.findLastIndex(({ coach }) => saysWeekChanged(coach));
  return turns.some(({ coach, student }, index) => {
    const question = turns[index - 1]?.coach ?? "";
    const talk = withoutChatSentences(`${question}\n${student}\n${coach}`);
    if (index <= lastSettled && replaceName(talk, name, "") === talk) return false;
    // The number in a name such as "3-minute thesis" says nothing of its work.
    return isSaid(minutes, lengthsIn(replaceName(student, name, "it"), {
      isAnswer: ASKS_HOW_LONG_PATTERN.test(question),
      soFar: estimatedMinutes && index <= lastChange ? "unknown" : estimatedMinutes,
    }));
  });
}

/** The question how long. When the student has answered it and LoadLens has read no length, it says what one looks like. */
function askHowLong(work: string, { recentMessages }: CoachRequest): CoachClarification {
  const question = `How many hours do you expect to need for ${work}?`;
  const isAskedAgain = recentMessages.at(-1)?.text.startsWith(question);
  return { type: "clarification", message: isAskedAgain ? `${question} A number is enough, such as 2.5.` : question };
}

/** The question how long, when a change gives a task a length that the student has not named, or null. */
export function askForLength(
  task: FlexibleTask,
  { changes: { estimatedMinutes } }: CoachProposalIntent,
  request: CoachRequest,
): CoachClarification | null {
  const isKept = estimatedMinutes === null || estimatedMinutes === task.estimatedMinutes;
  return isKept || hasNamed(estimatedMinutes, task, request)
    ? null
    : askHowLong(`${task.title} in all`, request);
}

/** What the student hears in place of a proposal for a deadline that waits, or null when it can go ahead. */
export function answerAboutWaiting(
  waiting: WaitingDeadline,
  intent: CoachProposalIntent,
  request: CoachRequest,
): CoachClarification | CoachLimitation | null {
  const { source, title } = waiting;
  if (!source) {
    return {
      type: "limitation",
      message: `${title} waits for your estimate, which the Coach cannot give for you. Enter it in the planner, under Before planning.`,
    };
  }
  if (intent.operation === "delete") {
    const instead = isSample(source) ? "" : " You can do that in the planner, under Before planning.";
    return {
      type: "limitation",
      message: `${title} comes from ${supplierOf(source)}, so the Coach cannot remove it.${instead}`,
    };
  }
  if (changesWhatIsImported(waiting, intent)) {
    return {
      type: "limitation",
      message: `${title} keeps the name and the deadline that it has in ${supplierOf(source)}. To plan it, I only need to know how long it takes.`,
    };
  }
  const { estimatedMinutes } = intent.changes;
  return estimatedMinutes === null || !hasNamed(estimatedMinutes, { title }, request)
    ? askHowLong(title, request)
    : null;
}
