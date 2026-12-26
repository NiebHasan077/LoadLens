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
  const isRefused = news.kind === "refused";
  return (
    <ActionCard
      actions={
        <>
          <button className="ghost-button" onClick={onClose} type="button">
            Not now
          </button>
          <button className="primary-button" onClick={onShow} type="button">
            {isRefused ? "Connect it again" : "See what is new"}
          </button>
        </>
      }
      kicker="Your Canvas calendar"
      title={isRefused ? "LoadLens can no longer read your calendar" : "Canvas has something new for your week"}
      titleId="canvas-news-title"
    >
      <p>
        {isRefused
          ? "The link no longer leads to a calendar, so new deadlines do not reach LoadLens. Copy it again in Canvas, under Calendar, then Calendar Feed."
          : `${listOf(news.titles)}. Nothing enters your week until you add it.`}
      </p>
    </ActionCard>
  );
}
