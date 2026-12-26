import { AI_FEATURES, AI_NOTICE_INTRODUCTION, whoReceives, type AiProvider } from "@/lib/loadlens/ai-notice";
import { Dialog } from "./Dialog";

/** What LoadLens sends to an AI model and to whom, with the student's answer below it. */
export function AiNotice({
  isOn,
  onAnswer,
  onClose,
  receivers,
}: {
  isOn: boolean;
  onAnswer: (isOn: boolean) => void;
  onClose: () => void;
  receivers: readonly AiProvider[];
}) {
  return (
    <Dialog
      className="ai-notice"
      closeLabel="Close this notice"
      description={AI_NOTICE_INTRODUCTION}
      kicker="AI and your data"
      onClose={onClose}
      title="What LoadLens sends to an AI model"
    >
      <dl>
        {AI_FEATURES.map(({ name, sends }) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>sends {sends}</dd>
          </div>
        ))}
      </dl>
      {whoReceives(receivers).map((text) => <p key={text}>{text}</p>)}
      <p>You can read this again, and turn AI off, at the end of each planner.</p>
      <div className="calendar-editor-actions">
        <button className="ghost-button" onClick={isOn ? () => onAnswer(false) : onClose} type="button">
          {isOn ? "Turn off AI" : "Not now"}
        </button>
        <button className="primary-button" onClick={isOn ? onClose : () => onAnswer(true)} type="button">
          {isOn ? "Close" : "Turn on AI"}
        </button>
      </div>
    </Dialog>
  );
}
