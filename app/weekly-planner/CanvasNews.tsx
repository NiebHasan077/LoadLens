import { ActionCard } from "../ActionCard";
import type { CanvasNews } from "./useCanvasCalendar";

const MOST_TITLES = 3;

/** The first titles, and how many more there are. */
function listOf(titles: string[]) {
  const rest = titles.length - MOST_TITLES;
  return new Intl.ListFormat("en-US").format(
    rest > 0 ? [...titles.slice(0, MOST_TITLES), `${rest} more`] : titles,
  );
}

/** What the card says of the news. */
function wordsFor(news: CanvasNews) {
  if (news.kind === "refused") {
    return {
      title: "LoadLens can no longer read your calendar",
      text: "The link no longer leads to a calendar, so new deadlines do not reach LoadLens. Copy it again in Canvas, under Calendar, then Calendar Feed.",
      action: "Connect it again",
    };
  }
  const { gone, titles } = news;
  const hasNew = titles.length > 0;
  return {
    title: hasNew ? "Canvas has something new for your week" : "Something in your week is gone from Canvas",
    text: [
      hasNew && `${listOf(titles)}.`,
      gone.length > 0 && `No longer there: ${listOf(gone)}.`,
      "Your week stays as it is until you decide.",
    ].filter(Boolean).join(" "),
    action: hasNew ? "See what is new" : "See what is gone",
  };
}

/** Tells the student what the planner has found in their Canvas calendar by itself. */
export function CanvasNewsCard({
  news,
  onClose,
  onShow,
}: {
  news: CanvasNews;
  onClose: () => void;
  onShow: () => void;
}) {
  const { action, text, title } = wordsFor(news);
  return (
    <ActionCard
      actions={
        <>
          <button className="ghost-button" onClick={onClose} type="button">
            Not now
          </button>
          <button className="primary-button" onClick={onShow} type="button">
            {action}
          </button>
        </>
      }
      kicker="Your Canvas calendar"
      title={title}
      titleId="canvas-news-title"
    >
      <p>{text}</p>
    </ActionCard>
  );
}
