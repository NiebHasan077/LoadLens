import {
  COACH_MAX_MESSAGES,
  type CoachItemKind,
  type CoachPlanner,
} from "./coach-contracts.ts";
import { deadlineOf, isCancellation, type ValidatedCoachAction } from "./coach-actions.ts";
import type { CoachChangeProposal } from "./coach-response.ts";
import { withoutChatSentences, type FactInWords } from "./coach-words.ts";
import type { PlannedWeek } from "./persistence.ts";
import { replaceName, withoutCourse } from "./same-work.ts";
import type { ScheduledTaskBlock } from "./types.ts";

export type CoachSessionResponseType =
  | "answer"
  | "clarification"
  | "change_proposal"
  | "limitation"
  | "error"
  /** The student took the question back before it had an answer. */
  | "stopped";

export type CoachSessionMessage = {
  id: string;
  role: "student" | "coach";
  responseType: CoachSessionResponseType | null;
  text: string;
  facts?: FactInWords[];
  /** Whether asking the question again can bring what this message does not. */
  canRetry?: boolean;
};

export type CoachSessionTarget = {
  id: string;
  kind: CoachItemKind;
  name: string;
};

type CurrentCoachItem = {
  id: string;
  kind: CoachItemKind;
  title: string;
  editable?: boolean;
};

export type CoachUndoOpportunity = {
  id: string;
  label: string;
  action?: ValidatedCoachAction;
  /** Started work that the change took off the week's plan with a deleted task. */
  removedBlocks?: ScheduledTaskBlock[];
  /** The planned next week from before the change, which can have reached it too. */
  nextWeek?: PlannedWeek;
};

/** A question that the Coach is working on. Aborting its controller takes it back. */
export type CoachRequest = {
  askedAt: number;
  controller: AbortController;
};

/** For a question that the student asks now. */
export function newCoachRequest(): CoachRequest {
  return { askedAt: Date.now(), controller: new AbortController() };
}

export type CoachSession = {
  messages: CoachSessionMessage[];
  draft: string;
  pendingProposal: CoachChangeProposal | null;
  selectedTarget: CoachSessionTarget | null;
  /** The question that the session waits for, which outlives the drawer and a look at the other planner. */
  request: CoachRequest | null;
  undoOpportunity: CoachUndoOpportunity | null;
};

export type CoachSessions = Record<CoachPlanner, CoachSession>;

export type CoachSessionAction =
  | { type: "append-messages"; messages: CoachSessionMessage[] }
  | { type: "set-draft"; draft: string }
  | { type: "set-proposal"; proposal: CoachChangeProposal | null }
  | { type: "select-target"; target: CoachSessionTarget | null }
  /** `question` is null when the student asks the last one again. */
  | { type: "ask"; request: CoachRequest; question: CoachSessionMessage | null }
  /** Ends a request. It does nothing once the session waits for it no longer. */
  | { type: "reply"; request: CoachRequest; message: CoachSessionMessage; proposal: CoachChangeProposal | null }
  | { type: "set-undo"; undo: CoachUndoOpportunity | null }
  | { type: "new-conversation" };

export function createCoachSession(): CoachSession {
  return {
    messages: [],
    draft: "",
    pendingProposal: null,
    selectedTarget: null,
    request: null,
    undoOpportunity: null,
  };
}

export function createCoachSessions(): CoachSessions {
  return {
    weekly: createCoachSession(),
    courses: createCoachSession(),
  };
}

export function reconcileCoachSelectedTarget(
  selectedTarget: CoachSessionTarget | null,
  currentItems: readonly CurrentCoachItem[],
): CoachSessionTarget | null {
  if (!selectedTarget) return null;
  const matches = currentItems.filter((item) =>
    item.id === selectedTarget.id && item.kind === selectedTarget.kind,
  );
  if (matches.length !== 1) return null;
  return {
    ...selectedTarget,
    name: matches[0].title,
  };
}

function normalizedMention(value: string) {
  return value.trim().toLocaleLowerCase().replace(/\s+/g, " ");
}

/** What a message can call an item: its whole title, or that without the course which Canvas puts behind it. */
function namesOf({ title }: CurrentCoachItem) {
  return [title, withoutCourse(title)].map(normalizedMention).filter((name) => name.length >= 3);
}

/** The items that a message names. Longer names are read first, so "Essay outline" does not name "Essay" as well. */
function itemsNamedIn(message: string, items: readonly CurrentCoachItem[]) {
  let rest = normalizedMention(message);
  const names = [...new Set(items.flatMap(namesOf))].sort((left, right) => right.length - left.length);
  const named = new Set(names.filter((name) => {
    const without = replaceName(rest, name, " ");
    const isNamed = without !== rest;
    rest = without;
    return isNamed;
  }));
  return items.filter((item) => namesOf(item).some((name) => named.has(name)));
}

export function resolveCoachConversationTarget(
  selectedTarget: CoachSessionTarget | null,
  currentMessage: string,
  recentMessages: readonly Pick<CoachSessionMessage, "text">[],
  currentItems: readonly CurrentCoachItem[],
): CoachSessionTarget | null {
  const reconciled = reconcileCoachSelectedTarget(selectedTarget, currentItems);
  if (reconciled) return reconciled;

  const searchableMessages = [
    currentMessage,
    // LoadLens speaks of a "proposal for you to review" itself, which means no "Proposal" and no "Review".
    ...[...recentMessages].reverse().map((message) => withoutChatSentences(message.text)),
  ];

  for (const message of searchableMessages) {
    const matches = itemsNamedIn(message, currentItems);
    const distinctTitles = new Set(matches.map((item) => normalizedMention(item.title)));
    if (distinctTitles.size > 1) return null;
    // Of two classes with one name, the one that is cancelled can be meant as well.
    const editableMatches = matches.some(({ kind }) => kind === "cancelled-event")
      ? []
      : matches.filter((item) => item.editable === true);
    const candidates = editableMatches.length === 1
      ? editableMatches
      : matches.length === 1
        ? matches
        : [];
    if (candidates.length === 1) {
      return {
        id: candidates[0].id,
        kind: candidates[0].kind,
        name: candidates[0].title,
      };
    }
    if (matches.length > 1) return null;
  }
  return null;
}

export function coachTargetAfterAction(
  action: ValidatedCoachAction,
): CoachSessionTarget | null {
  const { after, before, itemKind, targetId } = action;
  if (after) return { id: targetId, kind: itemKind, name: after.title };
  if (before && isCancellation(action)) return { id: targetId, kind: "cancelled-event", name: before.title };
  // Without its estimate a deadline waits again, so the student can go on about it.
  const waiting = deadlineOf(action);
  return waiting ? { id: waiting.id, kind: "waiting-deadline", name: waiting.title } : null;
}

export function appendCoachSessionMessages(
  session: CoachSession,
  messages: readonly CoachSessionMessage[],
): CoachSession {
  return {
    ...session,
    messages: [...session.messages, ...messages].slice(-COACH_MAX_MESSAGES),
  };
}

export function reduceCoachSession(
  session: CoachSession,
  action: CoachSessionAction,
): CoachSession {
  switch (action.type) {
    case "append-messages":
      return appendCoachSessionMessages(session, action.messages);
    case "set-draft":
      return { ...session, draft: action.draft.slice(0, 1_000) };
    case "set-proposal":
      return { ...session, pendingProposal: action.proposal };
    case "select-target":
      return { ...session, selectedTarget: action.target };
    case "ask": {
      const asking = { ...session, pendingProposal: null, request: action.request };
      return action.question
        ? { ...appendCoachSessionMessages(asking, [action.question]), draft: "" }
        : asking;
    }
    case "reply":
      return session.request === action.request
        ? {
            ...appendCoachSessionMessages(session, [action.message]),
            pendingProposal: action.proposal,
            request: null,
          }
        : session;
    case "set-undo":
      return { ...session, undoOpportunity: action.undo };
    case "new-conversation":
      return createCoachSession();
  }
}
