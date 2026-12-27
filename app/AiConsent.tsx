"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { aiNoticeId } from "@/lib/loadlens/ai-notice";
import { ActionCard } from "./ActionCard";
import { AiNotice } from "./AiNotice";
import { agreedNotice } from "./agreed-notice";
import { useBrowserValue } from "./browser-value";
import { useOpening } from "./Opening";

type AiConsent = {
  /** Whether the server has said that it has an AI provider, without which nothing is sent to one. */
  isAvailable: boolean;
  isOn: boolean;
  showNotice: () => void;
  /** Does what needs the AI, at once or after the student has agreed to the notice. */
  withConsent: (next: () => void) => void;
};

const AiConsentContext = createContext<AiConsent | null>(null);

export function useAiConsent() {
  const consent = useContext(AiConsentContext);
  if (!consent) throw new Error("useAiConsent needs an AiConsentProvider around it");
  return consent;
}

/**
 * Asks a student before their data first goes to an AI model. The notice opens
 * over the whole page, also over another dialog, and an answer of "Not now"
 * changes nothing.
 *
 * It names the providers that the server has set up. A page that could not learn
 * them asks nothing, and the server then refuses what the student has not agreed
 * to (consentRefusal).
 */
export function AiConsentProvider({ children }: { children: ReactNode }) {
  const receivers = useOpening()?.aiReceivers ?? [];
  const notice = aiNoticeId(receivers);
  const isOn = useBrowserValue(agreedNotice) === notice;
  const [question, setQuestion] = useState<{ next?: () => void } | null>(null);

  function answer(turnsOn: boolean) {
    agreedNotice.keep(turnsOn ? notice : null);
    setQuestion(null);
    if (turnsOn) question?.next?.();
  }

  return (
    <AiConsentContext
      value={{
        isAvailable: notice !== null,
        isOn,
        showNotice: () => setQuestion({}),
        withConsent(next) {
          if (notice === null || isOn) next();
          else setQuestion({ next });
        },
      }}
    >
      {children}
      {question && (
        <AiNotice isOn={isOn} onAnswer={answer} onClose={() => setQuestion(null)} receivers={receivers} />
      )}
    </AiConsentContext>
  );
}

/** Tells the student whether AI is on, and where to change it. */
export function AiConsentCard() {
  const { isAvailable, isOn, showNotice } = useAiConsent();
  if (!isAvailable) return null;
  return (
    <ActionCard
      actions={
        <button className="ghost-button" onClick={showNotice} type="button">See what is sent</button>
      }
      kicker="AI and your data"
      title={isOn ? "AI is on" : "AI is off"}
      titleId="ai-consent-title"
    >
      <p>
        {isOn
          ? "Plan with AI, the Coach, a task in your own words, and reading a syllabus send some of your data to an AI model when you use them."
          : "LoadLens asks you before it sends anything to an AI model."}
      </p>
    </ActionCard>
  );
}
