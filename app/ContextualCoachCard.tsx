import type { ContextualCoachCard as ContextualCoachCardModel } from "@/lib/loadlens/contextual-prompts";

export function ContextualCoachCard({
  card,
  onAsk,
}: {
  card: ContextualCoachCardModel;
  onAsk: (trigger: HTMLButtonElement, prompt: string) => void;
}) {
  const headingId = `${card.id}-title`;
  return (
    <aside
      aria-labelledby={headingId}
      className={`contextual-coach-card tone-${card.tone}`}
      data-testid={`${card.planner}-contextual-coach-card`}
    >
      <span className="contextual-card-tape" aria-hidden="true" />
      <span className={`contextual-card-sticker sticker-${card.sticker}`} aria-hidden="true">
        <i /><i /><i />
      </span>
      <div className="contextual-card-copy">
        <span className="section-kicker">{card.eyebrow}</span>
        <h2 id={headingId}>{card.title}</h2>
        <p>{card.body}</p>
        <button
          aria-label={`Ask LoadLens: ${card.prompt}`}
          onClick={(event) => onAsk(event.currentTarget, card.prompt)}
          type="button"
        >
          Ask LoadLens <span aria-hidden="true">→</span>
        </button>
      </div>
      <span className="contextual-card-decoration" aria-hidden="true">
        <i /><i /><i />
      </span>
    </aside>
  );
}
