import {
  COACH_MAX_MESSAGES,
  type CoachItemKind,
  type CoachPlanner,
} from "./coach-contracts.ts";
import type { CoachFact } from "./coach-context.ts";
import type { ValidatedCoachAction } from "./coach-actions.ts";
import type { CoachChangeProposal } from "./coach-response.ts";
import type { PlannedWeek } from "./persistence.ts";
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
  facts?: CoachFact[];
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

export type CoachFixtureProposal = {
  id: string;
  requestedSummary: string;
  targetName: string;
  currentValue: string;
  proposedValue: string;
  impact: string;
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
  pendingProposal: CoachFixtureProposal | CoachChangeProposal | null;
  selectedTarget: CoachSessionTarget | null;
  /** The question that the session waits for, which outlives the drawer and a look at the other planner. */
  request: CoachRequest | null;
  undoOpportunity: CoachUndoOpportunity | null;
};

export type CoachSessions = Record<CoachPlanner, CoachSession>;

export type CoachSessionAction =
  | { type: "append-messages"; messages: CoachSessionMessage[] }
  | { type: "set-draft"; draft: string }
  | { type: "set-proposal"; proposal: CoachFixtureProposal | CoachChangeProposal | null }
  | { type: "select-target"; target: CoachSessionTarget | null }
  /** `question` is null when the student asks the last one again. */
  | { type: "ask"; request: CoachRequest; question: CoachSessionMessage | null }
  /** Ends a request. It does nothing once the session waits for it no longer. */
  | { type: "reply"; request: CoachRequest; message: CoachSessionMessage; proposal: CoachChangeProposal | null }
  | { type: "set-undo"; undo: CoachUndoOpportunity | null }
  | { type: "new-conversation" };

export type CoachFixtureReply =
  | { type: Exclude<CoachSessionResponseType, "change_proposal">; message: string }
  | { type: "change_proposal"; message: string; proposal: CoachFixtureProposal };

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
    ...[...recentMessages].reverse().map((message) => message.text),
  ];

  for (const message of searchableMessages) {
    const normalizedMessage = normalizedMention(message);
    const matches = currentItems.filter((item) => {
      const title = normalizedMention(item.title);
      return title.length >= 3 && normalizedMessage.includes(title);
    });
    const distinctTitles = new Set(matches.map((item) => normalizedMention(item.title)));
    if (distinctTitles.size > 1) return null;
    const editableMatches = matches.filter((item) => item.editable === true);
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
  if (!action.after) return null;
  return {
    id: action.targetId,
    kind: action.itemKind,
    name: action.after.title,
  };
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

export function clearPlannerCoachSession(
  sessions: CoachSessions,
  planner: CoachPlanner,
): CoachSessions {
  return { ...sessions, [planner]: createCoachSession() };
}

function proposalFor(
  message: string,
  planner: CoachPlanner,
  selectedTarget: CoachSessionTarget | null,
): CoachFixtureReply {
  const targetName = selectedTarget?.name ?? (planner === "weekly" ? "Groceries" : "Afternoon sports");
  return {
    type: "change_proposal",
    message: `I prepared a one-item preview for ${targetName}.`,
    proposal: {
      id: `fixture-${planner}-proposal`,
      requestedSummary: message,
      targetName,
      currentValue: planner === "weekly" ? "Tuesday · 3:00–4:30 PM" : "Tuesday and Thursday · 4:00–5:30 PM",
      proposedValue: planner === "weekly" ? "Thursday · 4:30–6:00 PM" : "Monday and Wednesday · 4:00–5:30 PM",
      impact: planner === "weekly"
        ? "No new conflict in this interface preview; the real planner will recalculate workload before Apply."
        : "No course overlap in this interface preview; the real course analyzer will verify it before Apply.",
    },
  };
}

export function getCoachFixtureReply(
  message: string,
  planner: CoachPlanner,
  selectedTarget: CoachSessionTarget | null,
): CoachFixtureReply {
  const normalized = message.trim().toLocaleLowerCase();
  if (normalized.includes("simulate an error") || normalized === "error") {
    return {
      type: "error",
      message: "This is the Phase 3 error-state preview. No calendar changes were made.",
    };
  }
  if (
    normalized.includes("all my") ||
    normalized.includes("everything") ||
    normalized.includes("change all") ||
    (planner === "courses" && /\b(move|change|delete)\b/.test(normalized) && normalized.includes("course"))
  ) {
    return {
      type: "limitation",
      message: "I can preview one personal calendar item at a time. Official courses and broad replanning stay outside this Coach action.",
    };
  }
  const refersByPronoun = /\b(it|this|that)\b/.test(normalized);
  const asksForChange = /\b(move|rename|change|resize|delete|later|earlier)\b/.test(normalized);
  const namesFixtureTarget = normalized.includes("grocer") || normalized.includes("sport");
  if (asksForChange && refersByPronoun && !selectedTarget) {
    return {
      type: "clarification",
      message: "Which personal task or event do you mean? Select a calendar block or name one item.",
    };
  }
  if (asksForChange && (selectedTarget || namesFixtureTarget)) {
    return proposalFor(message, planner, selectedTarget);
  }
  return {
    type: "answer",
    message: planner === "weekly"
      ? "The Weekly Planner answer state is ready. In the connected phase, validated capacity facts will appear with this explanation."
      : "The Course Planner answer state is ready. In the connected phase, validated conflict and daily-load facts will appear here.",
  };
}
