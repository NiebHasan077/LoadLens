import type { ReactNode } from "react";

/** A card that tells the student something about the planner, with what they can do about it beside it. */
export function ActionCard({
  actions,
  below,
  children,
  kicker,
  title,
  titleId,
}: {
  actions: ReactNode;
  /** What needs the whole width of the card, under the rest. */
  below?: ReactNode;
  children: ReactNode;
  kicker: string;
  title: string;
  titleId: string;
}) {
  return (
    <section aria-labelledby={titleId} className="action-card">
      <div>
        <span className="section-kicker">{kicker}</span>
        <h2 id={titleId}>{title}</h2>
        {children}
      </div>
      <div className="action-card-buttons">{actions}</div>
      {below}
    </section>
  );
}
